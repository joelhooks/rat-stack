import { Effect, Layer } from "effect";

import { WarmCheckDisabled } from "./errors/warm-check-disabled.js";
import { WarmCheck } from "./warm-check.js";

export { warmCheckCapabilities } from "./warm-check.js";

export const disabledWarmCheckLayer = Layer.succeed(WarmCheck, {
  checkTypes: Effect.fn("WarmCheckOff.checkTypes")(() =>
    Effect.fail(new WarmCheckDisabled({ tool: "check_types" }))
  ),
  findSymbol: Effect.fn("WarmCheckOff.findSymbol")(() =>
    Effect.fail(new WarmCheckDisabled({ tool: "find_symbol" }))
  ),
  readSymbol: Effect.fn("WarmCheckOff.readSymbol")(() =>
    Effect.fail(new WarmCheckDisabled({ tool: "read_symbol" }))
  ),
  status: Effect.succeed({
    compilerVersion: "unavailable",
    fingerprint: "unavailable",
    memoryBytes: 0,
    mode: "cold" as const,
    note: "Warm check is turned off here. Run `pnpm check`.",
    uptimeMs: 0,
  }),
});
