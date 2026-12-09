# Encode repeated lessons in structure

**Applies when:** correcting a repeated bad pattern.

Move recurring corrections into types, lint, tests, or scripts. Choose the strongest mechanism that holds, and label missing fences honestly.

**Why:** Prose depends on every future reader remembering the correction.

**Example:** `scripts/oxlint-plugin-no-comments.ts` and its fixture tests turn the no-comments rule into a failing check.

A missing span is the same kind of lesson. Set `effectFn: ["inferred-span", "untraced"]` and turn `effectFnOpportunity` on, so a plain function returning `Effect.gen` must become `Effect.fn("Owner.operation")` or `Effect.fnUntraced`. With the default `["span"]`, the rule only matches code that already traces, so it never fires ([Effect Days 2026 workshop config](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/tsconfig.base.json#L29-L32), [LSP demo](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/docs/workshops/afternoon/lsp-demo.md#L26)).

**Held by:** `no-comments/no-comments`; `packages/core/test/no-comments-rule.test.ts`; `effectFnOpportunity` in `tsconfig.base.json`; `gardener`, step 4.

**Prior art:** Adapted from pstack's `principle-encode-lessons-in-structure` by Lauren Tan (MIT, `skills/rat-stack-mode/LICENSE-pstack`).
