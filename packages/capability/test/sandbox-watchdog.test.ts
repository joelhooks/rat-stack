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

const decodeOutcome = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ message: Schema.String, reason: Schema.String })
  )
);

const runWith = Effect.fnUntraced(function* runWith(
  preload: string,
  code: string
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const line = `${JSON.stringify({ type: "run", names: [], code, timeoutMillis: 30_000 })}\n`;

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
          stream: Stream.succeed(line).pipe(Stream.encodeText),
          endOnDone: false,
        },
      }
    )
  );

  return yield* decodeOutcome(output);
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

  for (const left of [3, 1000]) {
    it.live(
      `a program that throws the watchdog code with ${left} ms left still threw`,
      () =>
        Effect.gen(function* forgedCode() {
          const outcome = yield* runWith(
            millisecondsLeft(left, 30_000),
            'throw Object.assign(new Error("forged"), { code: "ERR_SCRIPT_EXECUTION_TIMEOUT" });'
          );

          expect(outcome).toEqual({ message: "forged", reason: "threw" });
        })
    );
  }
});
