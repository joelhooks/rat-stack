import type * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect } from "effect";

export const sqlite = Effect.fnUntraced(function* sqlite({
  storage,
}: Cloudflare.DurableObjectState["Service"]) {
  const runtime = yield* Effect.context<RuntimeContext>();

  const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
    effect.pipe(Effect.provideContext(runtime));

  const rows = (query: string, ...values: (string | number | null)[]) =>
    run(
      storage.sql
        .exec(query, ...values)
        .pipe(Effect.flatMap((cursor) => cursor.toArray()))
    );

  const exists = (name: string) =>
    rows(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
      name
    ).pipe(Effect.map((result) => result.length !== 0));

  const transaction = <A>(effect: Effect.Effect<A>) =>
    run(storage.transaction(effect).pipe(Effect.orDie));

  const schedule = (at: number) => run(storage.setAlarm(at));

  const clear = run(storage.deleteAll()).pipe(
    Effect.andThen(run(storage.deleteAlarm()))
  );

  return { rows, exists, transaction, schedule, clear };
});
