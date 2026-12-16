import { describe, expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Option, Schema } from "effect";

import { fenceMessage } from "../../../packages/core/test/fixtures/fence-message.js";
import {
  SmokeRefused,
  parseOrigin,
  replyOf,
  smokeChecks,
} from "../../../scripts/smoke-code-mode.ts";

const run = (result: Schema.Json, toolCalls: readonly string[] = []) =>
  JSON.stringify({ result, toolCalls });

const evidence = [
  {
    failed: false,
    text: run({ id: "item", title: "Title" }, ["search", "read"]),
  },
  { failed: true, text: "The program exceeded its execution timeout" },
  { failed: false, text: run({ fetched: false }) },
  { failed: false, text: run([]) },
  {
    failed: true,
    text: "The program has invalid JavaScript syntax. Only an async function body is accepted. Fix: remove module statements and return a value from the body.",
  },
  {
    failed: true,
    text: "The program requests module access. Guest programs cannot import modules. Fix: call the supplied tools instead.",
  },
];

describe("hosted code mode evidence", () => {
  it("accepts each result only for the check it proves and only on HTTP 200", () => {
    const checks = smokeChecks("provided query");

    expect(checks[0]?.code).toContain("provided query");
    expect(checks).toHaveLength(evidence.length);

    for (const [index, check] of checks.entries()) {
      for (const [other, reply] of evidence.entries()) {
        for (const status of [200, 429, 500, 502, 504]) {
          expect(
            check.judge({ ...reply, elapsedMs: 1, status }),
            check.name
          ).toBe(index === other && status === 200);
        }
      }

      for (const text of [
        "Rate limit exceeded",
        "Gateway Timeout",
        "Failed to fetch",
      ]) {
        expect(
          check.judge({ failed: true, text, elapsedMs: 1, status: 200 })
        ).toBe(false);
      }
    }
  });

  it("reads the matching JSON-RPC reply from either advertised transport", () => {
    const reply = { id: 1, result: { content: [{ text: "ok" }] } };
    const body = JSON.stringify(reply);

    expect(replyOf(body, "application/json")).toEqual(Option.some(reply));
    expect(
      replyOf(
        `: open\r\n\r\ndata: {}\r\n\r\ndata: ${body}\r\n\r\n`,
        "text/event-stream; charset=utf-8"
      )
    ).toEqual(Option.some(reply));
    expect(replyOf("data: {}\n\n", "text/event-stream")).toEqual(Option.none());
  });

  it.effect.prop(
    "redacts refused input and never sends URL credentials, paths or query data",
    { suffix: Arbitrary.schema(Schema.String) },
    ({ suffix }) =>
      Effect.gen(function* urls() {
        const address = `private-marker@host.example.test/extra?sample=private-marker#${suffix}`;
        const origin = yield* parseOrigin(`https://${address}`);

        expect(origin).toBe("https://host.example.test");

        for (const input of [
          address,
          `http://${address}`,
          "https://localhost",
        ]) {
          const error = yield* parseOrigin(input).pipe(Effect.flip);

          expect(JSON.stringify(error)).not.toContain("private-marker");
          expect(error.message).not.toContain("private-marker");
          expect(fenceMessage(error.message)).toBeDefined();
        }

        expect(
          fenceMessage(new SmokeRefused({ origin, failures: [suffix] }).message)
        ).toBeDefined();
      })
  );
});
