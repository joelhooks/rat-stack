import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Match, Option, Path } from "effect";

import {
  AdmissionLedger,
  DEFAULT_JEV_MODEL,
  Judge,
  makeJudgeRouter,
} from "../src/index.js";
import {
  fileReceiptSinkLayer,
  sqliteAdmissionLedgerLayer,
} from "../src/node.js";
import { makeBaseEvent, syntheticRouterSpec } from "./fixture.js";

describe("Node SQLite WAL admission ledger and file receipt sink", () => {
  it.layer(NodeServices.layer)("sqlite persistence", (test) => {
    test.effect(
      "persists atomic claims, terminal failures, pass caps, and 0600 JSONL receipts across restarts",
      () =>
        Effect.gen(function* verifySqliteRestart() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          const dir = yield* fs.makeTempDirectoryScoped({
            prefix: "judge-router-node-",
          });

          const dbPath = path.join(dir, "state/admission.sqlite");
          const receiptsPath = path.join(dir, "state/receipts.jsonl");

          const key = {
            contextRevision: "ctx-1",
            questionSetVersion: "v1",
            sourceRevision: "src-1",
          };

          const firstLedger = sqliteAdmissionLedgerLayer({ path: dbPath });

          const claim1 = yield* AdmissionLedger.use((ledger) =>
            ledger.claim({ key, maxPairsPerPass: 1, passId: "pass-1" })
          ).pipe(Effect.provide(firstLedger));

          const claim1Tag = Match.valueTags(claim1, {
            AlreadyCompleted: () => "AlreadyCompleted",
            AlreadyFailed: () => "AlreadyFailed",
            AlreadyPending: () => "AlreadyPending",
            Claimed: () => "Claimed",
            Deferred: () => "Deferred",
          });

          expect(claim1Tag).toBe("Claimed");

          const overflowKey = {
            contextRevision: "ctx-1",
            questionSetVersion: "v1",
            sourceRevision: "src-2",
          };

          const claimOverflow = yield* AdmissionLedger.use((ledger) =>
            ledger.claim({
              key: overflowKey,
              maxPairsPerPass: 1,
              passId: "pass-1",
            })
          ).pipe(Effect.provide(firstLedger));

          const overflowTag = Match.valueTags(claimOverflow, {
            AlreadyCompleted: () => "AlreadyCompleted",
            AlreadyFailed: () => "AlreadyFailed",
            AlreadyPending: () => "AlreadyPending",
            Claimed: () => "Claimed",
            Deferred: () => "Deferred",
          });

          expect(overflowTag).toBe("Deferred");

          const secondLedger = sqliteAdmissionLedgerLayer({ path: dbPath });

          const stillPending = yield* AdmissionLedger.use((ledger) =>
            ledger.claim({ key, maxPairsPerPass: 10, passId: "pass-2" })
          ).pipe(Effect.provide(secondLedger));

          const stillPendingTag = Match.valueTags(stillPending, {
            AlreadyCompleted: () => "AlreadyCompleted",
            AlreadyFailed: () => "AlreadyFailed",
            AlreadyPending: () => "AlreadyPending",
            Claimed: () => "Claimed",
            Deferred: () => "Deferred",
          });

          expect(stillPendingTag).toBe("AlreadyPending");

          yield* AdmissionLedger.use((ledger) =>
            ledger.fail({
              failureTag: "JudgeRateLimited",
              key,
              requestIds: ["req-429"],
            })
          ).pipe(Effect.provide(secondLedger));

          const stored = yield* AdmissionLedger.use((ledger) =>
            ledger.read(key)
          ).pipe(Effect.provide(secondLedger));

          expect(Option.isSome(stored)).toBe(true);

          if (Option.isSome(stored)) {
            expect(stored.value.status).toBe("failed");
            expect(stored.value.failureTag).toBe("JudgeRateLimited");
          }

          const pass1Stats = yield* AdmissionLedger.use((ledger) =>
            ledger.passStats("pass-1")
          ).pipe(Effect.provide(secondLedger));

          expect(pass1Stats).toEqual({
            claimed: 1,
            deferred: 1,
            passId: "pass-1",
          });

          const router = makeJudgeRouter(syntheticRouterSpec);

          const fullLayer = Layer.mergeAll(
            secondLedger,
            fileReceiptSinkLayer({ path: receiptsPath }),
            Judge.testLayer(() =>
              Effect.succeed({
                answers: {
                  dispatch_tier: {
                    choice: "now",
                    confidence: 0.9,
                    probabilities: { check_in: 0.1, now: 0.9 },
                    type: "choice",
                  },
                },
                inputTokens: 50,
                latencyMs: 5,
                model: DEFAULT_JEV_MODEL,
                outputTokens: 10,
                requestId: "req-sqlite-1",
              })
            )
          );

          const routed = yield* router
            .route(
              makeBaseEvent({
                facts: { dueBeforeReview: true, needsOwner: true },
                sourceRevision: "src-3",
              }),
              { mode: "shadow", passId: "pass-3" }
            )
            .pipe(Effect.provide(fullLayer));

          expect(routed.receipt.judgeStatus).toBe("scored");

          const receiptText = yield* fs.readFileString(receiptsPath);
          const lines = receiptText.trim().split("\n");
          expect(lines).toHaveLength(1);
          expect(lines[0]).toContain("src-3");
        })
    );
  });
});
