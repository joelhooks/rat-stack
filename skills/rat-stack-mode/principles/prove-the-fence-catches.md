# Prove the fence still catches

**Applies when:** changing lint config, the Effect diagnostics map, checker pins, or the gate itself.

Keep a test in the gate that plants the bugs each Effect rule exists for. Plant a floating Effect, try/catch in a generator, an Effect run inside an Effect, and a missing span. Assert that the checker fails and names each one.

**Why:** Deleting one config line silently turns every catch off. A floating write compiles, never runs, and leaves the data quietly wrong.

**Example:** The Effect Days 2026 workshop plants five compiling bugs, shows the rules catching them, then turns them all off by removing one config line ([LSP demo](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/docs/workshops/afternoon/lsp-demo.md#L24-L30), [switch off](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/docs/workshops/afternoon/lsp-demo.md#L79-L83), [expected counts](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/docs/workshops/afternoon/branches.md#L38-L44)). The workshop teaches it as a demo; rat-stack makes it a test.

**Held by:** `packages/core/test/effect-fence-canary.test.ts`, which runs the strict checker on each planted bug through the base config.

Read [the fence](/systems/fence). See also `skills/rat-stack-mode/principles/encode-lessons-in-structure.md`.
