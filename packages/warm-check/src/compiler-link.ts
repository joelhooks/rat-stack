import { Effect } from "effect";
import { API } from "typescript/async";
import type { LanguageServerSnapshotChanges } from "typescript/async";

import { CompilerSessionFailed } from "./errors/compiler-session-failed.js";
import type { LanguageServer } from "./language-server.js";

export const attachCompiler = Effect.fnUntraced(function* attachCompiler({
  pipe,
  whenGone,
}: Pick<LanguageServer, "pipe" | "whenGone">) {
  const ask = <A>(
    operation: string,
    evaluate: () => Promise<A>
  ): Effect.Effect<A, CompilerSessionFailed> =>
    Effect.raceFirst(
      Effect.tryPromise({
        catch: (cause) => new CompilerSessionFailed({ cause, operation }),
        try: evaluate,
      }),
      whenGone
    );

  const api = yield* Effect.acquireRelease(
    ask("attach", () => API.fromLSPConnection({ pipe })),
    (attached) => ask("close", () => attached.close()).pipe(Effect.ignore)
  );

  const forgetHeldSources = Effect.sync(() => {
    api.clearSourceFileCache();
  });

  const snapshot = (request: LanguageServerSnapshotChanges) =>
    Effect.acquireRelease(
      forgetHeldSources.pipe(
        Effect.andThen(
          ask("snapshot", () => api.getCurrentLanguageServerSnapshot(request))
        )
      ),
      (taken) =>
        ask("snapshot release", () => taken.dispose()).pipe(Effect.ignore)
    );

  return { api, ask, snapshot };
});

export type CompilerLink = Effect.Success<ReturnType<typeof attachCompiler>>;
