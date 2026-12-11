# Name each step with `Effect.gen`

**Applies when:** a step needs the value an earlier step produced, so the effects form a chain.

Put the chain in a generator: `Effect.gen` for a one-off value, `Effect.fn("Owner.operation")` for a function. Give every intermediate value a `const` from `yield*`. Anything that decorates the finished chain, such as `provideService`, `catchTag`, `retry`, `timeout`, `withSpan` or `orDie`, goes in a `.pipe` on the generator's result, or in the extra arguments of `Effect.fn`.

**Why:** Each `const` names a value a reviewer can find, and the lines run in the same order as the work. Nested `flatMap` callbacks hide those values in parameters, three closures deep, next to the error handling and tracing that should sit around the chain.

**Exceptions:**

- Reshaping one result needs no generator: `Effect.map`, `Effect.mapError`, `Effect.orDie`.
- A pipe with one `flatMap` and no further steps is already short enough.
- A plain function whose body only returns `Effect.gen` is already a typecheck error (`effectFnOpportunity`). Write `Effect.fn` or `Effect.fnUntraced` instead.

## Example

Before: the account and the seat live only inside nested callbacks.

```ts
import { Effect, Schema } from "effect";

export class NoAccount extends Schema.TaggedError<
  NoAccount,
  { readonly brand: unique symbol }
>()("NoAccount", { email: Schema.String }) {}

declare const findAccount: (
  email: string
) => Effect.Effect<{ readonly id: string }, NoAccount>;

declare const grantSeat: (
  accountId: string,
  course: string
) => Effect.Effect<{ readonly seat: number }>;

export const enrolment = findAccount("ada@example.com").pipe(
  Effect.flatMap((account) =>
    grantSeat(account.id, "effect-basics").pipe(
      Effect.map((grant) => ({ accountId: account.id, seat: grant.seat }))
    )
  ),
  Effect.catchTag("NoAccount", () => Effect.succeed("no account" as const)),
  Effect.withSpan("Enrolment.enrol")
);
```

After: each step has a name, and the recovery and the span wrap the whole sequence.

```ts
import { Effect, Schema } from "effect";

export class NoAccount extends Schema.TaggedError<
  NoAccount,
  { readonly brand: unique symbol }
>()("NoAccount", { email: Schema.String }) {}

declare const findAccount: (
  email: string
) => Effect.Effect<{ readonly id: string }, NoAccount>;

declare const grantSeat: (
  accountId: string,
  course: string
) => Effect.Effect<{ readonly seat: number }>;

export const enrolment = Effect.gen(function* enrol() {
  const account = yield* findAccount("ada@example.com");
  const grant = yield* grantSeat(account.id, "effect-basics");

  return { accountId: account.id, seat: grant.seat };
}).pipe(
  Effect.catchTag("NoAccount", () => Effect.succeed("no account" as const)),
  Effect.withSpan("Enrolment.enrol")
);
```

**In our code:** `packages/core/src/file-inspector.ts` binds `fileSystem` by name in its `make` generator and `content` inside `Effect.fn("FileInspector.inspect")`. `apps/catalog/src/CatalogWorker.ts` and `apps/swag/src/SwagWorker.ts` keep `Effect.provide` outside the generator.

**Held by:** prose. `effectFnOpportunity` in `tsconfig.base.json` catches a function that only wraps `Effect.gen`. Telling a dependent chain from a plain transform means knowing which callbacks read their argument, and no lint rule here does that precisely.

**Prior art:** the idea comes from Devin Jameson's effect-traits rule `sequence-effects-with-gen` at `967bd26`. The wording and the example are ours; see `PROVENANCE.md`.
