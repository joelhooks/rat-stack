import { expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";

import { checkReleaseAgeExclusions } from "../../../scripts/check-release-age-exclusions.ts";
import { fenceMessage } from "./fixtures/fence-message.ts";

const now = Date.parse("2026-12-02T10:00:00.000Z");

const offline = () => Promise.reject(new TypeError("Connection refused"));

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

      expect(result.stale).toHaveLength(1);
      expect(fenceMessage(result.stale[0] ?? "")).toMatchObject({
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

    expect(result.stale).toEqual([]);
    expect(result.warnings).toEqual([
      expect.stringContaining("`tool@1.0.0` was not checked"),
    ]);
  })
);

it.effect("never contacts npm when the workspace has no exclusions", () =>
  Effect.gen(function* checkEmpty() {
    const request = vi.fn<typeof fetch>();

    expect(yield* checkReleaseAgeExclusions({}, now, request)).toEqual({
      stale: [],
      warnings: [],
    });
    expect(request).not.toHaveBeenCalled();
  })
);
