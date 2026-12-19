import { Effect } from "effect";

import { TraceChecker } from "./trace-checker.js";
import type { TraceRun } from "./trace-checker.js";

export const shrinkFailingPrefix = Effect.fnUntraced(
  function* shrinkFailingPrefix(run: TraceRun) {
    const checker = yield* TraceChecker;
    const original = yield* checker.trace(run);

    if (original.kind !== "diverged") {
      return original;
    }

    const lines = run.trace.trimEnd().split(/\r?\n/u);
    let matched = 0;
    let failed = lines.length;
    let divergence = original;
    let incompleteReason: string | undefined;

    while (failed - matched > 1) {
      const length = Math.floor((matched + failed) / 2);
      const trace = lines.slice(0, length).join("\n");
      const result = yield* checker.trace({ ...run, trace });

      if (result.kind === "notChecked") {
        incompleteReason = result.reason;
        break;
      }

      if (result.kind === "diverged") {
        failed = length;
        divergence = result;
      } else {
        matched = length;
      }
    }

    return {
      ...divergence,
      incompleteReason,
      originalLength: lines.length,
      shrunkLength: failed,
      trace: lines.slice(0, failed).join("\n"),
    };
  }
);
