import { expect, it } from "@effect/vitest";
import { Effect, Option, Redacted, Result, Schema } from "effect";

import { WikiOperatorApi } from "../src/Wiki/OperatorApi.api.ts";
import { WikiValidationRejected } from "../src/Wiki/Rejections.rejection.ts";
import {
  authorized,
  site,
  testToken,
  upsert,
  world,
} from "./wiki-test-world.ts";

const input = (change: ReturnType<typeof upsert>) => ({
  expectedHeadRevision: 0,
  changes: [change],
});

const boundaryCases = [
  { body: ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ") },
  { body: ["ghp", "0123456789abcdef"].join("_") },
  { body: ["Bearer", "0123456789abcdef"].join(" ") },
  { body: ["WIKI_TOKEN", "example-test-0000"].join("=") },
  { body: [".env", "local"].join(".") },
  { body: [".brain", "projects", "example.svx"].join("/") },
  { body: [".pi", "agent", "sessions", "example.jsonl"].join("/") },
  { body: ["transcripts", "example.jsonl"].join("/") },
  { body: ["wiki", "example", "ts", "net"].join(".") },
  { body: [192, 168, 5, 20].join(".") },
  { route: "/wiki-other/claim" },
  { sourcePath: ".brain/resources/wiki-other/claim.svx" },
];

it.effect(
  "the write fence refuses every protected source and route pattern",
  () => {
    const { layer } = world();

    return Effect.gen(function* rejectBoundaryInputs() {
      const operator = yield* WikiOperatorApi.clientInProcess;

      for (const { body, ...overrides } of boundaryCases) {
        const outcome = yield* Effect.result(
          operator.CommitBatch(
            site,
            input({
              ...upsert("claim", body ?? "Public claim."),
              ...overrides,
            }),
            authorized
          )
        );

        expect(
          Result.isFailure(outcome),
          JSON.stringify({ body, ...overrides })
        ).toBe(true);

        if (
          Result.isFailure(outcome) &&
          Schema.is(WikiValidationRejected)(outcome.failure)
        ) {
          const [issue] = outcome.failure.diagnostics;

          if ("route" in overrides) {
            expect(issue?.what).toBe(
              "The route is outside the public wiki allowlist."
            );
          } else if ("sourcePath" in overrides) {
            expect(issue?.what).toBe(
              "The source path is outside the public wiki allowlist."
            );
          } else {
            expect(issue?.what).toBe(
              "The candidate contains material barred from the public wiki."
            );
          }
        } else {
          expect.unreachable("Expected WikiValidationRejected");
        }
      }
    }).pipe(Effect.scoped, Effect.provide(layer));
  }
);

it.effect(
  "static-shaped bibliography passes; unknown frontmatter and source fields fail",
  () => {
    const { layer } = world();

    return Effect.gen(function* checkBibliography() {
      const operator = yield* WikiOperatorApi.clientInProcess;
      const claim = upsert("claim", "![An illustration](/assets/fixture.svg)");

      const bibliography =
        "title: claim\ngroup: system\ndescription: A published claim.\nterms: [claim]\nsources:\n  - url: https://example.com/reference\n    title: Reference\n    publisher: Example\n    note: A linked source.\n    accessed: '2026-11-28'\n  - kind: recording\n    title: Recording\n    note: A recorded source.\n    recordedAt: '2026-11-28'";

      for (const metadata of [
        `${bibliography}\nunknown: true`,
        `${bibliography}\n    unknown: true`,
      ]) {
        const rejected = yield* Effect.flip(
          operator.ValidateBatch(
            site,
            input({ ...claim, text: `---\n${metadata}\n---\n\nClaim.` }),
            authorized
          )
        );

        expect(rejected._tag).toBe("WikiValidationRejected");
      }

      const valid = {
        ...claim,
        text: claim.text.replace("title: claim", bibliography),
      };

      const accepted = yield* operator.CommitBatch(
        site,
        input(valid),
        authorized
      );

      expect(accepted.version).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layer));
  }
);

it.effect(
  "wrong-length, wrong same-length, unset and empty tokens fail with Unauthorized",
  () =>
    Effect.gen(function* rejectAuthInputs() {
      const attempts = [
        [Option.some(testToken), "Bearer wiki-test-tokeX"],
        [Option.some(testToken), "Bearer short"],
        [Option.none(), "Bearer wiki-test-token"],
        [Option.some(Redacted.make("")), "Bearer "],
      ] as const;

      for (const [token, authorization] of attempts) {
        const { layer } = world(token);

        const denied = yield* Effect.gen(function* validateWithToken() {
          const operator = yield* WikiOperatorApi.clientInProcess;

          return yield* Effect.flip(
            operator.ValidateBatch(
              site,
              input(upsert("claim", "Public claim.")),
              { headers: { authorization } }
            )
          );
        }).pipe(Effect.scoped, Effect.provide(layer));

        expect(denied._tag).toBe("Unauthorized");
      }
    })
);
