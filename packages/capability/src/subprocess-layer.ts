import { Effect, Layer } from "effect";

import type { SubprocessOptions } from "./sandbox-subprocess.js";

export type { SubprocessOptions } from "./sandbox-subprocess.js";

export const layerSubprocess = (options?: SubprocessOptions) =>
  Layer.unwrap(
    Effect.promise(() => import("./sandbox-subprocess.js")).pipe(
      Effect.map((runtime) => runtime.layerSubprocess(options))
    )
  );
