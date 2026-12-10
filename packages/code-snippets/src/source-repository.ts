import { Context, Effect, Layer } from "effect";

import { SourceFault } from "./errors/source-fault.ts";
import type { Repository } from "./repositories.ts";

export class SourceRepository extends Context.Service<
  SourceRepository,
  {
    readonly repositories: readonly Repository[];
    readonly resolve: (
      repo: string,
      commit: string,
      path: string
    ) => Effect.Effect<string, SourceFault>;
  }
>()("@rat-stack/code-snippets/source-repository/SourceRepository") {
  static memory = (
    entries: readonly Repository[],
    blobs: ReadonlyMap<string, string>,
    unavailable = false
  ) =>
    Layer.succeed(
      SourceRepository,
      SourceRepository.of({
        repositories: entries,
        resolve: Effect.fn("SourceRepository.resolve")(function* resolve(
          repo: string,
          commit: string,
          path: string
        ) {
          if (!entries.some((entry) => entry.id === repo)) {
            return yield* new SourceFault({ kind: "repo" });
          }

          if (unavailable) {
            return yield* new SourceFault({ kind: "unavailable" });
          }

          const text = blobs.get(`${repo}:${commit}:${path}`);

          if (text !== undefined) {
            return text;
          }

          return yield* new SourceFault({
            kind: [...blobs.keys()].some((key) =>
              key.startsWith(`${repo}:${commit}:`)
            )
              ? "path"
              : "commit",
          });
        }),
      })
    );
}
