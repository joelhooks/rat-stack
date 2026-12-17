import { Effect } from "effect";

import CrashTail from "./crash-tail.js";

export { default as CrashTail } from "./crash-tail.js";

export const crashTailConsumers = Effect.gen(function* declareCrashTail() {
  return [yield* CrashTail];
});
