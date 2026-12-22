# Match every variant

**Applies when:** code picks behaviour by case over a union the application owns: a tagged union, a tagged error set, or a closed set of literals.

Dispatch with a matcher that the compiler checks for exhaustiveness. Then adding a variant fails the build at every place that has to decide about it.

- A `Schema.TaggedUnion` or an Effect UI `UiSchema.TaggedEnum` has `.match(value, handlers)` and `.matchOrElse`.
- A `Data.taggedEnum` has `$match`.
- Any other tagged value goes through `Match.valueTags(value, handlers)`, or `Match.value(value).pipe(Match.tagsExhaustive(handlers))`.
- A closed literal union goes through `Match.value(value).pipe(Match.when(...), Match.exhaustive)`.
- A tagged failure is handled with `Effect.catchTags`.

**Why:** A `switch` or an `if` ladder compiles happily when a variant is added and falls into whatever default was nearest. An exhaustive match turns that into a type error at the exact line that needs a decision.

**Exceptions:**

- **A single guard** is an `if`, using the union's guard (`Schema.is(Variant)` or the `guards` of a `Schema.TaggedUnion`) instead of comparing `_tag` by hand.
- **Partial on purpose.** Handle the cases you mean and name the fallback with `.matchOrElse` or `Match.orElse`, so the code doesn't pretend to be exhaustive.
- **Open sets we don't own,** like a parser's node types or another protocol's method names, have no exhaustive form. Handle the cases you need and name the fallback. `apps/site/scripts/markdown-html.ts` switches over mdast node types this way.

## Example

Before: a `switch` on `_tag`, which compiles even when a new outcome is added and the default swallows it.

```ts
import { Schema } from "effect";

export const Delivery = Schema.TaggedUnion({
  Bounced: { reason: Schema.String },
  Delivered: { at: Schema.Finite },
  Queued: {},
});

export const describe = (delivery: typeof Delivery.Type) => {
  switch (delivery._tag) {
    case "Delivered":
      return `delivered at ${delivery.at}`;
    case "Bounced":
      return `bounced: ${delivery.reason}`;
    default:
      return "waiting";
  }
};
```

After: the union's own matcher names every case, so a new variant is a type error here.

```ts
import { Schema } from "effect";

export const Delivery = Schema.TaggedUnion({
  Bounced: { reason: Schema.String },
  Delivered: { at: Schema.Finite },
  Queued: {},
});

export const describe = (delivery: typeof Delivery.Type) =>
  Delivery.match(delivery, {
    Bounced: ({ reason }) => `bounced: ${reason}`,
    Delivered: ({ at }) => `delivered at ${at}`,
    Queued: () => "waiting",
  });
```

**In our code:** `packages/devtools/src/devtools.ts` matches every `OutcomeSchema` case. `packages/workshop/src/workshop-help/handlers.ts` matches `HelpLookup` and `HelpFileOutcome`. `packages/wiki/src/Wiki/WikiEdits.ts` uses `Match.tagsExhaustive`.

**Held by:** `anti-slop-effect/no-manual-tag-comparison` refuses a `switch` on `_tag` and a hand-written `_tag ===` comparison. `anti-slop-effect/prefer-effect-match` refuses a chained ternary over one value's literals. A `switch` over a closed literal union with no `_tag` is not linted yet, because without types a rule cannot tell a closed union from an open set.

**Prior art:** the idea comes from Devin Jameson's effect-traits rule `dispatch-unions-exhaustively` at `967bd26`. The wording and the example are ours; see `PROVENANCE.md`.
