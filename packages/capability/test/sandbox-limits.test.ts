import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { SandboxError } from "../src/sandbox-error.js";
import { boundOutput } from "../src/sandbox-limits.js";
import { sandboxRunner } from "../src/sandbox-result.js";
import type { Invoke, SandboxRun } from "../src/sandbox-service.js";

const byteBudget = Arbitrary.schema(
  Schema.Natural.check(Schema.isLessThanOrEqualTo(256))
);

const logs = Arbitrary.schema(
  Schema.Array(Schema.String).check(Schema.isMaxLength(8))
);

const utf8 = new TextEncoder();

const echoName: Invoke = (name) => Effect.succeed({ ok: true, value: name });

const sizeOf = (value: SandboxRun | string): number =>
  utf8.encode(JSON.stringify(value)).length;

const auditOf = (run: SandboxRun): number =>
  sizeOf({ ...run, logs: [], result: null, truncated: false });

const referencePrefix = (text: string, budget: number) => {
  let remaining = Math.max(0, budget - 2);
  let kept = "";

  for (const character of text) {
    const cost = utf8.encode(JSON.stringify(character)).length - 2;

    if (cost > remaining) {
      break;
    }

    kept += character;
    remaining -= cost;
  }

  return kept;
};

const expectedResult = (text: string, room: number): string | null => {
  const space = room + 4;

  if (sizeOf(text) <= space) {
    return text;
  }

  return space < 2 ? null : referencePrefix(JSON.stringify(text), space);
};

const expectedLogs = (text: string, room: number): string[] => {
  if (room < 2) {
    return [];
  }

  const kept = referencePrefix(text, room);

  return kept === "" && text !== "" ? [] : [kept];
};

const awkwardPiece = Schema.Literals([
  "a",
  "\u007F",
  "\u0000",
  "\b",
  "\t",
  "\n",
  "\u000B",
  "\f",
  "\r",
  "\u001F",
  '"',
  "\\",
  "\u0080",
  "é",
  "\u07FF",
  "\u0800",
  "€",
  "\uFFFF",
  "\u{10000}",
  "😀",
  "\uD800",
  "\uDFFF",
]);

const awkwardText = Arbitrary.schema(
  Schema.Array(awkwardPiece).check(Schema.isMaxLength(24))
);

const awkwardLogs = Arbitrary.schema(
  Schema.Array(Schema.Array(awkwardPiece).check(Schema.isMaxLength(12))).check(
    Schema.isMaxLength(8)
  )
);

describe("sandbox limits", () => {
  it.prop(
    "truncation keeps the longest prefix a character-by-character encoder keeps",
    { budget: byteBudget, pieces: awkwardText },
    ({ budget, pieces }) => {
      const text = pieces.join("");
      const room = budget - auditOf({ logs: [], result: null });
      const asLog = boundOutput({ logs: [text], result: null }, budget);
      const asResult = boundOutput({ logs: [], result: text }, budget);

      expect(asLog.logs).toEqual(expectedLogs(text, room));
      expect(asResult.result).toBe(expectedResult(text, room));
    }
  );

  it.prop(
    "the whole serialized run stays within budget and keeps its audit",
    {
      budget: Arbitrary.schema(
        Schema.Natural.check(Schema.isLessThanOrEqualTo(512))
      ),
      logs: awkwardLogs,
      plainLogs: logs,
      result: Arbitrary.schema(Schema.Json),
    },
    ({ budget, logs: pieces, plainLogs, result }) => {
      const run = {
        diagnostic: {
          kind: "ToolFailure",
          message: "safe failure",
          tag: "BudgetExceeded",
        },
        logs: [...pieces.map((piece) => piece.join("")), ...plainLogs],
        result,
        toolCalls: ["first", "second"],
      } as const;

      const bounded = boundOutput(run, budget);

      const untouched =
        JSON.stringify(bounded.result) === JSON.stringify(result) &&
        JSON.stringify(bounded.logs) === JSON.stringify(run.logs);

      if (auditOf(run) <= budget) {
        expect(sizeOf(bounded)).toBeLessThanOrEqual(budget);
      }

      if (sizeOf({ ...run, logs: [], truncated: false }) <= budget) {
        expect(bounded.result).toEqual(result);
      }

      expect(bounded.diagnostic).toEqual(run.diagnostic);
      expect(bounded.toolCalls).toEqual(run.toolCalls);
      expect(bounded.truncated).toBe(!untouched);
    }
  );

  it.effect.prop(
    "only the admitted prefix reaches handlers and remains on limit failure",
    {
      budget: Arbitrary.schema(
        Schema.Natural.check(Schema.isLessThanOrEqualTo(8))
      ),
      count: Arbitrary.schema(
        Schema.Natural.check(Schema.isLessThanOrEqualTo(16))
      ),
    },
    ({ budget, count }) =>
      Effect.gen(function* countsAdmissions() {
        const called: string[] = [];

        const names = Array.from(
          { length: count },
          (_, index) => `call${index}`
        );

        const invoke: Invoke = (name) =>
          Effect.sync(() => {
            called.push(name);

            return { ok: true, value: null };
          });

        const run = sandboxRunner(
          (_code, dispatch) =>
            Effect.gen(function* executePlan() {
              for (const name of names) {
                const outcome = yield* dispatch(name, {});

                if (!outcome.ok) {
                  return yield* new SandboxError({
                    diagnostic: outcome.diagnostic,
                    logs: [],
                    message: "limit",
                    reason: "threw",
                  });
                }
              }

              return { logs: [], result: null };
            }),
          { maxToolCalls: budget }
        );

        const result = yield* run("", invoke, names);

        expect(called).toEqual(names.slice(0, budget));
        expect(result.toolCalls).toEqual(called);
        expect(result.diagnostic?.kind).toBe(
          count > budget ? "ToolCallLimitExceeded" : undefined
        );
      })
  );

  it.effect(
    "only shortened tool names mark the call history as truncated",
    () =>
      Effect.gen(function* recordsToolNames() {
        const long = "x".repeat(104);
        const fits = "x".repeat(62);

        const run = sandboxRunner((name, dispatch) =>
          dispatch(name, {}).pipe(
            Effect.map((result) => ({ logs: [], result }))
          )
        );

        expect(yield* run(long, echoName)).toMatchObject({
          result: { ok: true, value: long },
          toolCalls: [fits],
          truncated: true,
        });
        expect(yield* run(fits, echoName)).toMatchObject({
          toolCalls: [fits],
          truncated: false,
        });
        expect(yield* run(long, echoName, [long])).toMatchObject({
          toolCalls: [long],
          truncated: false,
        });
      })
  );

  it.effect("reports cuts in tool names supplied by the sandbox adapter", () =>
    Effect.gen(function* recordsAdapterCalls() {
      const run = sandboxRunner(() =>
        Effect.succeed({
          logs: [],
          result: null,
          toolCalls: ["é".repeat(32), "next"],
          truncated: false,
        })
      );

      expect(yield* run("", echoName)).toMatchObject({
        toolCalls: ["é".repeat(31), "next"],
        truncated: true,
      });
    })
  );

  it("zero output budget removes content and marks truncation", () => {
    expect(
      boundOutput({ logs: ["😀"], result: "value", toolCalls: ["write"] }, 0)
    ).toEqual({
      logs: [],
      result: null,
      toolCalls: ["write"],
      truncated: true,
    });
  });
});
