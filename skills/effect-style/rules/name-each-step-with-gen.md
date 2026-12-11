# Name each step with `Effect.gen`

**Applies when:** two or more effects run in order and a later one reads an earlier one's result.

Write the sequence as `Effect.gen`, or as `Effect.fn("Owner.operation")` when it is a reusable function. Bind each result to a name with `yield*`. Wrappers that act on the whole effect stay outside the generator: `provideService`, `catchTag`, `retry`, `timeout`, `withSpan` and `orDie` go in a `.pipe` after it, or as extra arguments to `Effect.fn`.

**Why:** A generator reads top to bottom in the order the steps run, and every intermediate value has a name a reviewer can search for. A `flatMap` chain buries each value in a callback parameter and mixes the steps with the plumbing around them.

**Exceptions:**

- One transform of one effect needs no generator: `Effect.map`, `Effect.mapError`, `Effect.orDie`.
- A single `flatMap` into one more call, with nothing after it, can stay a pipe.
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

**In our code:** `packages/core/src/file-inspector.ts` binds `fileSystem` and `content` by name inside `Effect.fn("FileInspector.inspect")`. `apps/catalog/src/CatalogWorker.ts` and `apps/swag/src/SwagWorker.ts` keep `Effect.provide` outside the generator.

**Held by:** prose. `effectFnOpportunity` in `tsconfig.base.json` catches a function that only wraps `Effect.gen`. Telling a dependent chain from a plain transform means knowing which callbacks read their argument, and no lint rule here does that precisely.

**Prior art:** the idea comes from Devin Jameson's effect-traits rule `sequence-effects-with-gen` at `967bd26`. The wording and the example are ours; see `PROVENANCE.md`.
