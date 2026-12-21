import { Effect, FileSystem, Option, Path, Result, Schema } from "effect";

export interface GuardMutation {
  readonly name: string;
  readonly apply: (source: string) => Option.Option<string>;
}

export const MutationReportSchema = Schema.Struct({
  total: Schema.Natural,
  killed: Schema.Natural,
  survived: Schema.Natural,
  results: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.Literals(["killed", "survived"]),
      detail: Schema.String,
    })
  ),
});

export type MutationReport = typeof MutationReportSchema.Type;

export class MutationNotApplied extends Schema.TaggedError<
  MutationNotApplied,
  { readonly brand: unique symbol }
>()("MutationNotApplied", { guard: Schema.String, target: Schema.String }) {
  override get message() {
    return `Mutation ${this.guard} made no change to ${this.target}. Check the guard pattern.`;
  }
}

export const checkGuardMutations = Effect.fn("checkGuardMutations")(
  function* checkGuardMutations<E, R>(
    target: string,
    mutations: readonly GuardMutation[],
    verify: (copy: string) => Effect.Effect<void, E, R>
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const original = yield* fs.readFileString(target);

    const check = Effect.fnUntraced(function* check(source: string) {
      const directory = yield* Effect.acquireRelease(
        fs.makeTempDirectory({ prefix: "ratstack-guard-" }),
        (dir) =>
          fs.remove(dir, { recursive: true, force: true }).pipe(Effect.orDie)
      );

      const copy = path.join(directory, path.basename(target));
      yield* fs.writeFileString(copy, source);

      return yield* Effect.result(verify(copy));
    }, Effect.scoped);

    const baseline = yield* check(original);
    yield* Effect.fromResult(baseline);

    const results = yield* Effect.forEach(
      mutations,
      (mutation) =>
        Effect.gen(function* runMutation() {
          const source = mutation.apply(original);

          if (Option.isNone(source) || source.value === original) {
            return yield* new MutationNotApplied({
              guard: mutation.name,
              target,
            });
          }

          const result = yield* check(source.value);

          return Result.match(result, {
            onFailure: (error) => ({
              name: mutation.name,
              status: "killed" as const,
              detail: String(error),
            }),
            onSuccess: () => ({
              name: mutation.name,
              status: "survived" as const,
              detail: "Verification still passed",
            }),
          });
        }),
      { concurrency: 1 }
    );

    const killed = results.filter(({ status }) => status === "killed").length;

    return MutationReportSchema.make({
      results,
      killed,
      survived: results.length - killed,
      total: results.length,
    });
  }
);
