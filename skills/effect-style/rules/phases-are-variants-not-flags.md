# Phases are variants, not flags

**Applies when:** a record describes one workflow that is in exactly one phase at a time: a Model field, a request status, a stored outcome.

Describe the phases as a Schema-backed tagged union, and put each phase's data on its own variant. A loaded result exists only on `Loaded`, and a failure reason only on `Failed`. Keep facts that really are independent as separate fields, and keep a genuinely two-valued fact as a boolean.

This rule is about the data. When the phases also have transitions inside one process, with retries, timers, cancellation or side effects, the lifecycle is a machine. Follow [add a lifecycle machine](/skills/add-a-lifecycle-machine) and let its context hold the union. When the lifecycle outlives a request, it belongs to an Alchemy Domain model, as `AGENTS.md` says.

**Why:** Three booleans allow eight combinations, and a workflow with four phases has four. Every reader of the flags has to guard against the other four, and one forgets. With a union, the impossible states have no representation, and [match every variant](./match-every-variant.md) makes each reader handle every real one.

**Exceptions:**

- **Independent facts:** `ready` beside `search` in the docs Model is a separate fact, not a phase of the search.
- **A format someone else owns** keeps its shape: an API contract, a database row, a stored cursor. Decode it into the union where it enters the app.

## Example

Before: flags and nullable fields that can disagree, such as loading with a result already set.

```ts
import { Schema } from "effect";

export const Lookup = Schema.Struct({
  error: Schema.NullOr(Schema.String),
  loading: Schema.Boolean,
  result: Schema.NullOr(Schema.Array(Schema.String)),
});

export const label = (lookup: typeof Lookup.Type) =>
  lookup.loading
    ? "Searching"
    : lookup.error !== null
      ? lookup.error
      : `${lookup.result?.length ?? 0} matches`;
```

After: one variant per phase, each carrying only its own data.

```ts
import { Schema } from "effect";

export const Lookup = Schema.TaggedUnion({
  Failed: { reason: Schema.String },
  Idle: {},
  Loaded: { result: Schema.Array(Schema.String) },
  Loading: {},
});

export const label = (lookup: typeof Lookup.Type) =>
  Lookup.match(lookup, {
    Failed: ({ reason }) => reason,
    Idle: () => "Type to search",
    Loaded: ({ result }) => `${result.length} matches`,
    Loading: () => "Searching",
  });
```

**In our code:** `apps/web/src/client/docs/model.ts` holds `SearchState` and `ReadState` as `UiSchema.TaggedEnum` phases (`Idle`, `Loading`, `Loaded`, `Failed`). `packages/core/src/flag-ladder.ts` describes flag thresholds and exits as tagged unions.

**Held by:** prose. A lint rule can count boolean fields but cannot tell exclusive phases from independent facts. [Implicit state machines](/lore/implicit-state-machines) and [lifecycles are machines](/lore/lifecycles-are-machines) explain the cost of leaving them scattered.

**Prior art:** the idea comes from Devin Jameson's effect-traits rule `model-exclusive-phases-as-variants` at `967bd26`. The wording and the example are ours; see `PROVENANCE.md`.
