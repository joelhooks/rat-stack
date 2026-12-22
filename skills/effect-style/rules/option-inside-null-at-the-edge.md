# Use `Option` inside, `null` at the edge

**Applies when:** application code holds a value that may be absent: a lookup result, an optional Model field, a Message payload.

Inside the application, carry possible absence as `Option<A>` and describe it with `Schema.Option(A)`. Where data crosses a boundary that speaks `null` or `undefined`, convert once: `Schema.OptionFromNullOr` or `Schema.OptionFromUndefinedOr` in the schema that decodes it, or `Option.fromNullishOr` at the call that receives it. Don't assert that a lookup found something; return the `Option` and let the caller decide.

When a miss means something to the caller, such as "this report does not exist" against "you may not see it", name the outcomes as variants instead. `HelpLookup` in `packages/workshop/src/workshop-help/store.ts` returns `Found` or `Missing`.

**Why:** `Option` puts the missing case in the type, so `Option.match` and `Option.getOrElse` make every reader handle it. A `null` that leaks inward becomes one more check that the next reader forgets.

**Exceptions:**

- **Wire and storage formats keep their `null`.** A contract field, a database row, a stored cursor or a recorded fixture describes someone else's format. `cursor: Schema.NullOr(Schema.String)` in `HelpListQuery` stays as it is.
- **A yes-or-no presence check** can test the value directly without building an `Option`.
- **A view that renders nothing** for an empty slot isn't holding state, so returning `null` there is fine.
- **Missing is not unknown.** A source that did not answer is a different fact from an answer of "none". Follow `skills/rat-stack-mode/principles/keep-unknown-distinct.md`.

## Example

Before: `null` escapes the lookup, and the row type leaks the storage format into the app.

```ts
import { Schema } from "effect";

export const MemberRow = Schema.Struct({
  email: Schema.String,
  nickname: Schema.NullOr(Schema.String),
});

declare const members: ReadonlyMap<string, typeof MemberRow.Type>;

export const findMember = (email: string) => members.get(email) ?? null;

export const greetingFor = (email: string) => {
  const member = findMember(email);

  return member === null ? "Hello" : `Hello ${member.nickname ?? member.email}`;
};
```

After: the schema converts `null` once at decode, and the lookup returns an `Option`.

```ts
import { Option, Schema } from "effect";

export const MemberRow = Schema.Struct({
  email: Schema.String,
  nickname: Schema.OptionFromNullOr(Schema.String),
});

declare const members: ReadonlyMap<string, typeof MemberRow.Type>;

export const findMember = (email: string) =>
  Option.fromUndefinedOr(members.get(email));

export const greetingFor = (email: string) =>
  Option.match(findMember(email), {
    onNone: () => "Hello",
    onSome: (member) =>
      `Hello ${Option.getOrElse(member.nickname, () => member.email)}`,
  });
```

**In our code:** `apps/web/src/features/route.ts` decodes the search query with `Schema.OptionFromNullOr(Schema.String)`. `packages/swag/src/Vault/VaultSql.ts` turns a missing row into an `Option` with `Option.fromNullishOr` where the query returns. `packages/flags/src/memory.ts` returns an `Option` from its map lookup.

**Held by:** prose. Whether a `null` belongs to a wire format or to the app depends on where the value goes next, which a lint rule cannot see.

**Prior art:** the idea comes from Devin Jameson's effect-traits rule `represent-missing-lookups-explicitly` at `967bd26`. The wording and the example are ours; see `PROVENANCE.md`.
