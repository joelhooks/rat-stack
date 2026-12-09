import { Effect } from "effect";

import type { RuntimeAssets } from "./asset-directory.js";

export const contentAssetsForBuild = Effect.fn("contentAssetsForBuild")(
  function* contentAssetsForBuild(
    directory: string,
    generation: string,
    runtime: RuntimeAssets = {}
  ) {
    const assets =
      globalThis.__ALCHEMY_RUNTIME__ === true
        ? undefined
        : yield* Effect.promise(() => import("./asset-directory.js")).pipe(
            Effect.flatMap(({ assetDirectoryForBuild }) =>
              assetDirectoryForBuild(directory, { ...runtime, generation })
            )
          );

    return assets === undefined
      ? assets
      : {
          directory: assets,
          htmlHandling: "none" as const,
          runWorkerFirst: true,
        };
  }
);
