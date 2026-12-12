---
name: effect-style
description: House style for writing Effect code in rat-stack, one rule per file with a checked before-and-after example. Use when writing, reviewing or refactoring Effect code, when choosing between a pipe and Effect.gen, declaring tagged errors, handling a value that may be missing, dispatching on a union, or modelling the phases of a workflow.
plain: "Name each step in a generator, give every failure reason its own tag, keep absence in Option, match every variant, and model phases as variants."
diagram: |-
  Effect code
  ├ steps    → named yields
  ├ failures → tag per reason
  ├ absence  → Option
  ├ cases    → match all
  └ phases   → tagged union
      │
  lint where precise
  prose where not
---

# Effect style

Rules for how rat-stack writes Effect code. [AGENTS.md](/AGENTS.md) is law and wins over anything here. Read the installed Effect package's `AGENTS.md` first (for example `packages/core/node_modules/effect/AGENTS.md`); these rules sit on top of it.

Each rule is one file under `rules/`, with where it applies, why, its exceptions, a before-and-after example and what holds it. Every TypeScript example typechecks against the pinned Effect in `pnpm check`: the content build writes each fence to `apps/site/dist/doc-fences/`, and `apps/site/tsconfig.doc-fences.json` checks them.

## Rules

- [Name each step with `Effect.gen`](https://github.com/joelhooks/rat-stack/blob/main/skills/effect-style/rules/name-each-step-with-gen.md): when a later effect reads an earlier result, bind each result by name; wrappers stay outside.
- [One tagged error per failure reason](https://github.com/joelhooks/rat-stack/blob/main/skills/effect-style/rules/one-tagged-error-per-reason.md): each reason is its own tag with typed fields; the sentence comes from a `message` getter. Lint: `rat-stack-patterns/tagged-error-no-message-only`.
- [Use `Option` inside, `null` at the edge](https://github.com/joelhooks/rat-stack/blob/main/skills/effect-style/rules/option-inside-null-at-the-edge.md): possible absence is `Option` in the app; wire and storage formats keep their `null` and convert once.
- [Match every variant](https://github.com/joelhooks/rat-stack/blob/main/skills/effect-style/rules/match-every-variant.md): dispatch on an owned union with an exhaustive matcher, never a `switch`. Lint: `anti-slop-effect/no-manual-tag-comparison`.
- [Phases are variants, not flags](https://github.com/joelhooks/rat-stack/blob/main/skills/effect-style/rules/phases-are-variants-not-flags.md): exclusive phases form a tagged union, and each variant carries only the data of its own phase; transitions belong to a machine.

## Check an app against the rules

From an installed rat-stack checkout, run `node scripts/effect-style-audit.ts .` to check this app. Pass other local checkout paths to compare them. Use `--json` for one record per checkout. Keep the report private.

The audit checks tracked skill files and root lint settings. It runs the tagged-error rule on tracked runtime source in a temporary directory. Review candidates by hand. For each failure, ask what the caller can do differently. Keep one public refusal when disclosing the reason would expose private information.

For the other traits, follow a request through the app. In search, look at the [filter parser](https://github.com/joelhooks/rat-stack/blob/main/apps/site/src/search-request.ts), the [content store](https://github.com/joelhooks/rat-stack/blob/main/apps/site/src/content-store.ts) and the [reader](https://github.com/joelhooks/rat-stack/blob/main/apps/web/src/features/app.ts). Check where absence becomes an `Option`, where a step needs an earlier result, and how the view handles each phase. When an app needs an exception, record the reason and link its test.

## Already covered elsewhere

These topics have a rat-stack page or a reference file already. Follow it instead of a second copy here.

- **Services and layers:** `packages/core/src/file-inspector.ts` is the reference shape. Read [services capture dependencies](/lore/services-capture-dependencies) and [the layer constructor pattern](/lore/layer-constructor-pattern).
- **Decode and encode at boundaries:** [schemas define the boundary](/lore/schemas-define-the-boundary).
- **`catchTag` or `orDie`:** [handle expected failures without hiding defects](/lore/error-model) and [failures keep their meaning](/lore/failures-keep-their-meaning).
- **Scopes and resource acquisition:** [scopes release resources when work ends](/lore/scopes-own-resources), held by `rat-stack-patterns/acquire-release-constructs-in-acquire-body`.
- **Bounded concurrency and `forEach`:** [concurrent work needs an owner](/lore/concurrent-work-needs-an-owner) and the [durability](/skills/durability) patterns.
- **Streams:** too little of our code uses `Stream` to ground a house rule. Use the streams section of Effect's `AGENTS.md` and [backpressure reaches the producer](/lore/backpressure-reaches-the-producer).
- **Tests with `@effect/vitest`:** [test a behaviour](/skills/test-behaviour) and [tests that earn their place](/lore/tests-that-earn-their-place) cover `it.effect`, `it.layer` and `it.prop`.
- **Effect UI naming:** Messages are past-tense facts such as `SubmittedSearch` and `FailedRead`. The installed guide `effect/ai-docs/src/90_ui/01_basics/20_naming.ts` sets that, and `apps/web/src/client/**` already follows it.

## Not adopted

- Comments that explain surprises: rat-stack bans comments in code. Put the surprise in a name, a type, a test or the Brain.
- Blank-line layout rules: Oxfmt owns layout.
- Choosing pipe shape by counting steps: an agent miscounts, and [name each step with `Effect.gen`](https://github.com/joelhooks/rat-stack/blob/main/skills/effect-style/rules/name-each-step-with-gen.md) already decides when a sequence becomes a generator.
- Preferring particular helpers, such as non-empty array guards: too narrow to state as a house rule.

## Credit

The rules adapt ideas from Devin Jameson's [effect-traits](https://github.com/devinjameson/effect-traits) at commit `967bd26`. That repository has no licence, so no text or example was copied; `PROVENANCE.md` records each rule.
