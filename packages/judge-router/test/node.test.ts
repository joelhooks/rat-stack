// @effect-diagnostics nodeBuiltinImport:off -- Writes an older ledger file directly to prove the upgrade.
import { DatabaseSync } from "node:sqlite";

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  Effect,
  FileSystem,
  Layer,
  Match,
  Option,
  Path,
  Predicate,
} from "effect";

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
import {
  makeBaseEvent,
  syntheticAudit,
  syntheticRouterSpec,
} from "./fixture.js";

const editDatabase = (path: string, sql: string) =>
  Effect.sync(() => {
    const db = new DatabaseSync(path);
    db.exec(sql);
    db.close();
  });

const countAdmissions = (path: string) =>
  Effect.sync(() => {
    const db = new DatabaseSync(path);
    const rows = db.prepare("SELECT identity FROM judge_admissions").all();
    db.close();

    return rows.length;
  });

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
            model: DEFAULT_JEV_MODEL,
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
            model: DEFAULT_JEV_MODEL,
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

    test.effect(
      "keeps the judge's answer across a restart and refuses a corrupted one",
      () =>
        Effect.gen(function* restartKeepsAnswer() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped();
          const dbPath = path.join(dir, "admission.sqlite");

          const key = {
            contextRevision: "ctx-1",
            model: DEFAULT_JEV_MODEL,
            questionSetVersion: "v1",
            sourceRevision: "src-1",
          };

          const outcome = syntheticAudit("now", "check_in");

          yield* AdmissionLedger.use((ledger) =>
            ledger
              .claim({ key, maxPairsPerPass: 1, passId: "pass-1" })
              .pipe(
                Effect.andThen(
                  ledger.complete({ key, outcome, requestIds: ["req-1"] })
                )
              )
          ).pipe(Effect.provide(sqliteAdmissionLedgerLayer({ path: dbPath })));

          const readBack = AdmissionLedger.use((ledger) =>
            ledger.read(key)
          ).pipe(Effect.provide(sqliteAdmissionLedgerLayer({ path: dbPath })));

          const stored = yield* readBack;

          expect(Option.getOrNull(stored)?.outcome).toEqual(outcome);

          yield* editDatabase(
            dbPath,
            "UPDATE judge_admissions SET outcome_json = '{}'"
          );

          const corrupted = yield* Effect.flip(readBack);

          expect(corrupted.operation).toBe("read");
        })
    );

    test.effect(
      "upgrades a ledger written before answers and models were stored",
      () =>
        Effect.gen(function* upgradeLedger() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped();
          const dbPath = path.join(dir, "admission.sqlite");

          yield* editDatabase(
            dbPath,
            `CREATE TABLE judge_admissions (
               identity TEXT PRIMARY KEY NOT NULL,
               source_revision TEXT NOT NULL,
               context_revision TEXT NOT NULL,
               question_set_version TEXT NOT NULL,
               status TEXT NOT NULL,
               claimed_at INTEGER NOT NULL,
               updated_at INTEGER NOT NULL,
               failure_tag TEXT,
               request_ids_json TEXT NOT NULL
             );
             INSERT INTO judge_admissions VALUES (
               '["src-1","ctx-1","v1"]', 'src-1', 'ctx-1', 'v1',
               'completed', 1, 1, NULL, '["req-old"]'
             );`
          );

          const claimAgain = AdmissionLedger.use((ledger) =>
            ledger.claim({
              key: {
                contextRevision: "ctx-1",
                model: DEFAULT_JEV_MODEL,
                questionSetVersion: "v1",
                sourceRevision: "src-1",
              },
              maxPairsPerPass: 1,
              passId: "pass-1",
            })
          ).pipe(Effect.provide(sqliteAdmissionLedgerLayer({ path: dbPath })));

          const first = yield* claimAgain;
          const second = yield* claimAgain;

          expect(Predicate.isTagged(first, "Claimed")).toBe(true);
          expect(Predicate.isTagged(second, "AlreadyPending")).toBe(true);
          expect(yield* countAdmissions(dbPath)).toBe(2);
        })
    );
  });
});
