import { expect, it, vi } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { checkReleaseAgeExclusions } from "../../../scripts/check-release-age-exclusions.ts";
import { fenceMessage } from "./fixtures/fence-message.ts";

const now = Date.parse("2026-12-02T10:00:00.000Z");

const offline = () => Promise.reject(new TypeError("Connection refused"));

const failingRegistry = (url: string) =>
  Promise.resolve(
    url.endsWith("/error")
      ? new Response(null, { status: 500 })
      : Response.json({ time: [] })
  );

it.effect(
  "fails an aged exclusion, keeps a fresh one, and warns on unpublished versions",
  () =>
    Effect.gen(function* checkRegistryEvidence() {
      const requests: string[] = [];

      const request = (url: string) => {
        requests.push(url);

        return Promise.resolve(
          url === "https://registry.npmjs.org/%40test%2Ftool"
            ? Response.json({
                time: {
                  "1.0.0": "2026-12-02T08:59:59.999Z",
                  "1.1.0-beta.1": "2026-12-02T09:00:00.001Z",
                },
              })
            : new Response(null, { status: 404 })
        );
      };

      const result = yield* checkReleaseAgeExclusions(
        {
          minimumReleaseAge: 60,
          minimumReleaseAgeExclude: [
            "@test/tool@1.0.0",
            "@test/tool@1.1.0-beta.1",
            "@test/tool@0.0.0",
            "unpublished@0.0.0",
          ],
        },
        now,
        request
      );

      expect(result.violations).toHaveLength(1);
      expect(fenceMessage(result.violations[0] ?? "")).toMatchObject({
        what: "Release-age exclusion `@test/tool@1.0.0` is stale.",
        why: "Its npm publish time is older than the 60-minute release-age window.",
        fix: "remove the entry from `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`.",
      });
      expect(result.warnings).toEqual([
        expect.stringContaining(
          "`@test/tool@0.0.0` has no known npm publish time"
        ),
        expect.stringContaining(
          "`unpublished@0.0.0` has no known npm publish time"
        ),
      ]);
      expect(requests).toHaveLength(2);
    })
);

it.effect("does not block when npm is unreachable", () =>
  Effect.gen(function* checkOffline() {
    const result = yield* checkReleaseAgeExclusions(
      { minimumReleaseAgeExclude: ["tool@1.0.0"] },
      now,
      offline
    );

    expect(result.violations).toEqual([]);
    expect(result.warnings).toEqual([
      expect.stringContaining("`tool@1.0.0` was not checked"),
    ]);
  })
);

it.effect("rejects name-only and range entries without npm metadata", () =>
  Effect.gen(function* checkInvalidExclusions() {
    const request = vi.fn<typeof fetch>();
    const entries = ["foo", "foo@^1"];

    const result = yield* checkReleaseAgeExclusions(
      { minimumReleaseAgeExclude: entries },
      now,
      request
    );

    expect(result.violations.map(fenceMessage)).toEqual(
      entries.map((entry) => ({
        what: `Release-age exclusion \`${entry}\` is not an exact pin.`,
        why: "A name or range can exempt future releases.",
        fix: "remove it or replace it with an exact `package@version` in `pnpm-workspace.yaml`.",
      }))
    );
    expect(request).not.toHaveBeenCalled();
  })
);

it.effect(
  "a stalled packument times out after 30 seconds without blocking another lookup",
  () =>
    Effect.gen(function* checkTimeout() {
      const requests: string[] = [];

      const request = (url: string) => {
        requests.push(url);

        return url.endsWith("/hung")
          ? Promise.resolve(new Response(new ReadableStream()))
          : Promise.resolve(
              Response.json({ time: { "1.0.0": "2026-12-02T09:59:59.999Z" } })
            );
      };

      const fiber = yield* Effect.forkChild(
        checkReleaseAgeExclusions(
          { minimumReleaseAgeExclude: ["hung@1.0.0", "fresh@1.0.0"] },
          now,
          request
        )
      );

      yield* TestClock.adjust("29 seconds");

      expect(requests).toEqual([
        "https://registry.npmjs.org/hung",
        "https://registry.npmjs.org/fresh",
      ]);
      expect(fiber.pollUnsafe()).toBeUndefined();

      yield* TestClock.adjust("1 second");

      const result = yield* Fiber.join(fiber);

      expect(result.violations).toEqual([]);
      expect(result.warnings).toEqual([
        expect.stringContaining("`hung@1.0.0` was not checked"),
      ]);
    })
);

it.effect("warns and passes on registry errors and invalid metadata", () =>
  Effect.gen(function* checkRegistryFailures() {
    const result = yield* checkReleaseAgeExclusions(
      { minimumReleaseAgeExclude: ["error@1.0.0", "invalid@1.0.0"] },
      now,
      failingRegistry
    );

    expect(result.violations).toEqual([]);
    expect(result.warnings).toEqual([
      expect.stringContaining("`error@1.0.0` was not checked"),
      expect.stringContaining("`invalid@1.0.0` was not checked"),
    ]);
  })
);

it.effect("never contacts npm when the workspace has no exclusions", () =>
  Effect.gen(function* checkEmpty() {
    const request = vi.fn<typeof fetch>();

    expect(yield* checkReleaseAgeExclusions({}, now, request)).toEqual({
      violations: [],
      warnings: [],
    });
    expect(request).not.toHaveBeenCalled();
  })
);
