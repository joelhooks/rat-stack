import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { RUNNER_SOURCE } from "../src/sandbox-subprocess.js";

const watchdogFiresEarlyBy = (early: number) => `
import { Script } from "node:vm";
const run = Script.prototype.runInContext;
let clock = 0;
performance.now = () => clock;
Script.prototype.runInContext = function (context, options) {
  try {
    return run.call(this, context, options);
  } catch (error) {
    if (error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
      clock += options.timeout - ${early};
    }
    throw error;
  }
};
`;

const millisecondsLeft = (left: number, timeoutMillis: number) => `
import { Script } from "node:vm";
const run = Script.prototype.runInContext;
const clock = [0];
performance.now = () => clock.pop() ?? ${timeoutMillis - left};
Script.prototype.runInContext = function (context) {
  return run.call(this, context);
};
`;

const forged =
  'Object.assign(new Error("forged"), { code: "ERR_SCRIPT_EXECUTION_TIMEOUT" })';

const failedCall = {
  type: "result",
  id: 1,
  ok: false,
  error: { message: "no" },
  diagnosticId: 1,
};

const decodeOutcome = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ message: Schema.String, reason: Schema.String })
  )
);

const runWith = Effect.fnUntraced(function* runWith(
  preload: string,
  code: string,
  ...replies: readonly (typeof failedCall)[]
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const lines = [
    { type: "run", names: ["lookup"], code, timeoutMillis: 30_000 },
    ...replies,
  ]
    .map((message) => `${JSON.stringify(message)}\n`)
    .join("");

  const output = yield* spawner.string(
    ChildProcess.make(
      process.execPath,
      [
        "--permission",
        "--disallow-code-generation-from-strings",
        "--import",
        `data:text/javascript,${encodeURIComponent(preload)}`,
        "--input-type=module",
        "-e",
        RUNNER_SOURCE,
      ],
      {
        env: {},
        extendEnv: false,
        stdin: {
          stream: Stream.succeed(lines).pipe(Stream.encodeText),
          endOnDone: false,
        },
      }
    )
  );

  return yield* decodeOutcome(
    output.slice(output.trimEnd().lastIndexOf("\n") + 1)
  );
}, Effect.provide(NodeServices.layer));

describe("subprocess watchdog", () => {
  for (const early of [0, 2, 8]) {
    it.live(`reports a watchdog ${early} ms early as a timeout`, () =>
      Effect.gen(function* earlyWatchdog() {
        const outcome = yield* runWith(
          watchdogFiresEarlyBy(early),
          "await 0; for (;;) {}"
        );

        expect(outcome).toEqual({
          message: "The program exceeded its execution timeout",
          reason: "timeout",
        });
      })
    );
  }

  it.live(
    "refuses a watchdog code far from the budget and reports both times",
    () =>
      Effect.gen(function* farFromBudget() {
        const outcome = yield* runWith(watchdogFiresEarlyBy(20), "for (;;) {}");

        expect(outcome).toEqual({
          message:
            "The program failed. Node reported a timeout after 980.000 ms of a 1000 ms budget",
          reason: "threw",
        });
      })
  );

  for (const left of [2, 1000]) {
    it.live(
      `a program that throws the watchdog code with ${left} ms left still threw`,
      () =>
        Effect.gen(function* forgedCode() {
          const outcome = yield* runWith(
            millisecondsLeft(left, 30_000),
            `throw ${forged};`
          );

          expect(outcome).toEqual({ message: "forged", reason: "threw" });
        })
    );
  }

  for (const { expected, left } of [
    {
      left: 2,
      expected: {
        message: "The program exceeded its execution timeout",
        reason: "timeout",
      },
    },
    {
      left: 1000,
      expected: {
        message:
          "The program failed. Node reported a timeout after 0.000 ms of a 1000 ms budget",
        reason: "threw",
      },
    },
  ]) {
    it.live(
      `a watchdog code forged outside the program's own catch with ${left} ms left is ${expected.reason}`,
      () =>
        Effect.gen(function* escapedCode() {
          const outcome = yield* runWith(
            millisecondsLeft(left, 30_000),
            `Object.defineProperty(Error.prototype, "__ratDiagnostic", { set() { throw ${forged}; } }); await tools.lookup({});`,
            failedCall
          );

          expect(outcome).toEqual(expected);
        })
    );
  }
});
