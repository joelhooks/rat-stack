# One tagged error per failure reason

**Applies when:** declaring the expected failures of application code: a handler, a service, a capability or a contract.

Give each reason for failure its own `Schema.TaggedError`. Its fields carry what a caller needs to act: the rejected value, the limit, the id. Build the text a person reads from those fields in a `get message()` getter. Never tell reasons apart with different message strings on one shared error.

**Why:** Callers and tests recover with `catchTag` and `catchTags`, and the error type lists every way the call can fail. When two reasons share a tag, the only way to tell them apart is to read prose, and a reworded message silently changes behaviour.

This is how rat-stack's law "Errors are part of the interface" holds in code: the fields keep the source context, and the reason lives in the tag, not in the sentence. When the error is a fence message (a lint rule, a content-build violation, a startup failure, a deploy refusal), the getter also follows the fence grammar in `AGENTS.md`, `<what>. <why>. Fix: <step>`. Other errors only need to say what failed and keep their context.

**Exceptions:**

- **Opaque boundary errors.** A security or privacy boundary deliberately collapses its internal reasons into one wire tag, so a caller learns nothing it shouldn't. `Unauthenticated` is the only auth failure that crosses the wire; see [the auth system](/systems/auth) and `skills/rat-stack-mode/principles/keep-boundary-words-honest.md`. Keep its internal reasons apart inside the server if you need them, and don't split the tag.
- **Fixed wire text.** When a contract promises one exact sentence, keep one tag for that reason and pin the text with `Schema.Literal(TEXT)`, as the swag refusals in `packages/core/src/swag-*.ts` do.
- **Related reasons handled together.** Group them as a `Schema.Union` alias, or as one parent error with a tagged `reason` field that callers open with `Effect.catchReason`.
- **A wrapped provider failure** that callers treat as one reason is one tag, with the original in `cause: Schema.Defect()`. See `FileStatsError` in `packages/core/src/stats.ts`.
- **Defects** are bugs, not reasons; they need no tag. [Handle expected failures without hiding defects](/lore/error-model) and [failures keep their meaning](/lore/failures-keep-their-meaning) set the `catchTag` and `orDie` policy.
- **Scripts and tests.** A script's fatal error that prints and exits has no caller to match it, and the lint rule below skips scripts and tests.

## Example

Before: two reasons share one tag, so a caller can only compare strings.

```ts
import { Effect, Schema } from "effect";

export class ImportRefused extends Schema.TaggedError<
  ImportRefused,
  { readonly brand: unique symbol }
>()("ImportRefused", { message: Schema.String }) {}

declare const columns: readonly string[];
declare const rowCount: number;

export const checkImport = Effect.gen(function* checkImport() {
  if (!columns.includes("email")) {
    return yield* new ImportRefused({
      message: "The file has no email column.",
    });
  }

  if (rowCount > 10_000) {
    return yield* new ImportRefused({ message: `Too many rows: ${rowCount}.` });
  }

  return rowCount;
});
```

After: each reason is a tag with the data a caller acts on, and the getter writes the sentence.

```ts
import { Effect, Schema } from "effect";

export class MissingColumn extends Schema.TaggedError<
  MissingColumn,
  { readonly brand: unique symbol }
>()("MissingColumn", { column: Schema.String }) {
  override get message() {
    return `The file has no \`${this.column}\` column. Each row needs one to import. Fix: add a \`${this.column}\` header to the first row.`;
  }
}

export class TooManyRows extends Schema.TaggedError<
  TooManyRows,
  { readonly brand: unique symbol }
>()("TooManyRows", { limit: Schema.Int, rows: Schema.Int }) {
  override get message() {
    return `The file has ${this.rows} rows. One import takes at most ${this.limit}. Fix: split it into files of ${this.limit} rows or fewer.`;
  }
}

declare const columns: readonly string[];
declare const rowCount: number;

export const checkImport = Effect.gen(function* checkImport() {
  if (!columns.includes("email")) {
    return yield* new MissingColumn({ column: "email" });
  }

  if (rowCount > 10_000) {
    return yield* new TooManyRows({ limit: 10_000, rows: rowCount });
  }

  return rowCount;
});

export const imported = checkImport.pipe(
  Effect.catchTags({
    MissingColumn: (failure) => Effect.succeed(`ask for ${failure.column}`),
    TooManyRows: (failure) => Effect.succeed(`split at ${failure.limit}`),
  })
);
```

**In our code:** `apps/site/src/search-request.ts` refuses a search with `UnknownSearchKind` or `SeveralSearchKinds`, each in its own file, and `apps/site/src/app.ts` handles both by tag. `scripts/deploy-build.ts` builds its fence message from `command` and `detail` in `get message()`.

**Held by:** `rat-stack-patterns/tagged-error-no-message-only` in `scripts/oxlint-plugin-patterns.ts`, tested in `packages/core/test/patterns-rule.test.ts`. In `apps/*/src` and `packages/*/src` it refuses a `Schema.TaggedError` whose only field is a `message` that isn't one `Schema.Literal`, including `Schema.Literals`, which would let several reasons share one tag. It reads the fields as an object literal or a `Schema.Struct`. It cannot see two reasons hidden behind richer fields; review still has to.

**Prior art:** the idea comes from Devin Jameson's effect-traits rule `tag-each-failure-reason` at `967bd26`. The wording and the example are ours; see `PROVENANCE.md`.
