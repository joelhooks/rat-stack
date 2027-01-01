# Provenance

rat-stack bans comments in code (see AGENTS.md). Credit for borrowed code lives here instead.

| Code | Origin | Notes |
| --- | --- | --- |
| `packages/voice/patches/@livekit__agents-plugin-elevenlabs@1.12.1.patch` | LiveKit [agents-js issue #2733](https://github.com/livekit/agents-js/issues/2733), [PR #2734](https://github.com/livekit/agents-js/pull/2734), [8c499d65092a3d74d83d6f9b51b071bf8bee7c22](https://github.com/livekit/agents-js/commit/8c499d65092a3d74d83d6f9b51b071bf8bee7c22), Apache-2.0 | Backported the dialogue clock fix to the published TypeScript, ESM and CommonJS files. Remove the patch and its workspace entry once the installed upstream release includes the fix. |
| `packages/core/test/layer-composition.test.ts`, `packages/core/test/fixtures/layer-composition/` | [effect-solutions](https://github.com/kitlangton/effect-solutions/blob/09f82e6c5c928e7232cd32daf04d7c6a830b63f7/packages/website/docs/04-services-and-layers.md) | adapted from effect-solutions by Kit Langton (MIT) @ 09f82e6. The same-instance versus separate-instance example becomes a counted-construction fixture with independently written services. |
| `scripts/oxlint-plugin-xstate-effect.ts` | [statelyai/xstate](https://github.com/statelyai/xstate) `scripts/oxlint-plugin-xstate-effect.mjs` at `xstate@6.0.0-alpha.58` (commit `0748e1b`), MIT | Ported onto the typed `@oxlint/plugins` API with the same behavior. Diff the logic against upstream when refreshing. |
| `scripts/oxlint-plugin-effect-tests.ts` | [t3code](https://github.com/pingdotgg/t3code) `oxlint-plugin-t3code/rules/no-manual-effect-runtime-in-tests.ts` | Adapted. |
| `rat-stack-patterns/hoist-schema-compile` in `scripts/oxlint-plugin-patterns.ts` | [t3code](https://github.com/pingdotgg/t3code/tree/bf1adc825c) `oxlint-plugin-t3code/rules/no-inline-schema-compile.ts` at `bf1adc825c`, MIT, Copyright (c) 2026 T3 Tools Inc. | Reimplemented on rat-stack's import resolution, not copied. The compiler method list and the aliased-namespace idea come from t3. Effect 4.2 caches compiled parsers per schema AST, so this rule reports only schemas built per call, not static references, and it records its remaining sites as `compile` budgets in `tools/oxlint/landmines/baseline.json`. |
| `scripts/check-suppressions.ts` | [t3code](https://github.com/pingdotgg/t3code/tree/bf1adc825c) `.macroscope/approvability.md` and `oxlint-plugin-t3code/rules/require-suppression-reason.ts` at `bf1adc825c`, MIT, Copyright (c) 2026 T3 Tools Inc. | Written from scratch. The idea comes from t3: a change that adds or broadens a lint, type-checker or LSP suppression, in a directive or in config, needs human review. rat-stack makes it a warn-only CI job summary instead of a review-bot gate. `no-comments/directive-reason` already required a reason on `@effect-diagnostics`, as t3's rule does for every suppression. |
| `packages/iphone/README.md` (tap region freshness and failure sections), `tap-refuses-repainted-region` in `packages/iphone/vectors/act-location.v2.json`, `packages/iphone/test/failure-docs.test.ts` | [PallavAg/mobile-dive](https://github.com/PallavAg/mobile-dive/tree/ca2f037f194a13f944d14a04ac4c5ce47e7e67c9) `Docs/Architecture.md` ("Your own mix") and `Docs/Development.md` at `ca2f037`, Apache 2.0, Copyright 2026 PallavAg | Ideas only; no code copied. The quoted rule is "A tap is refused if that part of the screen changed since the picture." The failure sections follow its rule that every fault code has a troubleshooting entry and a script checks it. |
| `packages/core/src/config-service.ts` | [opencode](https://github.com/sst/opencode) `packages/opencode/src/effect/config-service.ts` | Pattern moved onto the Effect 4 API. |
| `packages/capability/src/catalog.ts` | Executor's kernel IR and Cloudflare's Code Mode | Types for the code-mode `tools` object are generated from JSON Schema, never from Effect internals. |
| `packages/capability/test/mcp-harness.ts` | Effect's own `McpServer` tests | The server layer becomes a web handler; a fetch shim keeps the session headers. |
| `packages/capability/src/sandbox-subprocess.ts`, `packages/capability/test/sandbox-orphan.test.ts`, VM-timeout cases in `packages/capability/test/sandbox.test.ts` | ported from a downstream fix to the vendored capability package |  |
| `skills/security-audit/` | [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill/tree/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8), MIT, Copyright (c) 2025-2026 Cloudflare, Inc. | `SKILL.md` is adapted for defensive review. Other upstream files are unchanged. `RAT-STACK.md` and `UPSTREAM.md` are local additions. See `LICENSE` and `UPSTREAM.md` there. |
| `skills/effect-style/rules/` | Ideas from Devin Jameson's [effect-traits](https://github.com/devinjameson/effect-traits/tree/967bd26ec0ec8dd4cc24d4c206287d4a00081d5d) at `967bd26`, which has no licence | No text, example or slug was copied; each rule and example is written from scratch. `name-each-step-with-gen.md` from `sequence-effects-with-gen`; `one-tagged-error-per-reason.md` from `tag-each-failure-reason`; `option-inside-null-at-the-edge.md` from `represent-missing-lookups-explicitly`; `match-every-variant.md` from `dispatch-unions-exhaustively`; `phases-are-variants-not-flags.md` from `model-exclusive-phases-as-variants`. The `rat-stack-patterns/tagged-error-no-message-only` lint rule enforces the second. |
| `tools/oxlint/anti-slop/` | [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) at `c44ef22`, MIT; seven rules, their tests, and the Effect AST helper selectively merged from [K-Mistele/anti-slop](https://github.com/K-Mistele/anti-slop/tree/b7c1619b4d51b4815e89ba3700a975a6ec54b8c3), MIT | Vendored and owned; see `UPSTREAM.md` there for the exact selection, local diagnostics, tests, and rejected rules. Existing files retain upstream comments; new imports follow the local no-comments rule. |
| `tools/oxlint/landmines/` | [interfere-inc/landmines](https://github.com/interfere-inc/landmines/tree/2536897dfd8cd57fb33b1eeadbb42b58a7f9de13), MIT | Four testing rules and selected fixtures adapted without an npm dependency; `no-test-doubles` keeps a narrow subset of upstream's matchers and adds Effect `Layer.mock`. `UPSTREAM.md` records the copied paths, the rejected matchers, and the local budget check. |
| `apps/site/scripts/smartypants.ts` | [parse-latin](https://github.com/wooorm/parse-latin) and [retext-smartypants](https://github.com/retextjs/retext-smartypants), MIT, Copyright (c) Titus Wormer, as bundled in `mdsvex@0.12.8` | Ported to TypeScript over a reduced node model, without the backtick rule, so doubled backticks and apostrophes stay literal as in GFM. |
| `apps/site/scripts/markdown-html.ts` | [mdast-util-to-hast](https://github.com/syntax-tree/mdast-util-to-hast) and [mdurl](https://github.com/markdown-it/mdurl) `encode`, MIT, as bundled in `mdsvex@0.12.8`; [Svelte](https://github.com/sveltejs/svelte) `clean_nodes` whitespace rules at `svelte@5.57.1`, MIT | Ported to keep the generated HTML unchanged after Svelte and mdsvex left the workspace. |
| `apps/site/scripts/document-html.ts` (`arrowIcon`) | [Heroicons](https://heroicons.com) v2 24px outline `arrow-right`, MIT, Copyright (c) Tailwind Labs, Inc. | The arrow path is inlined as SVG; the package is not a dependency. |
| `apps/site/scripts/document-html.ts` (copy prompt) | [Hugeicons](https://hugeicons.com) `@hugeicons/core-free-icons@4.3.5`, `Tick02Icon`, MIT, Copyright (c) 2025 Hugeicons | The checkmark path is inlined as SVG; the package is not a dependency. |

## Box modeling (`packages/box-modeling`)

The package runs [Baku](https://github.com/anomalyco/baku) (GPL-3.0-or-later) as a separate program that the host installs. No Baku source is copied, bundled or downloaded. `engine/baku-program.js` is original and calls Blender's API through Baku.

These projects were read, on 2026-12-25, for ideas only. No code or text was copied:

- [mifsopo1/MifBlender](https://github.com/mifsopo1/MifBlender) at `1083f63`: naming an edge by the point nearest it, and saying why a loop stops. Its add-on is MIT; its server and book have their own terms.
- [wrong-nebula/sculta](https://github.com/wrong-nebula/sculta) at `6b63c23`, GPL-3.0: why face numbers can't be trusted after an edit.
- [sixtysevenlf/dsh-blender-plugin](https://github.com/sixtysevenlf/dsh-blender-plugin) at `7eebec7`, BSD-3-Clause: looking after every edit, and calibrating each view by itself.
- [HoldMyBeer-gg/blenderwright](https://github.com/HoldMyBeer-gg/blenderwright) at `04b10e5`, MIT: raw code off by default.
- [arjun988/blender-skills](https://github.com/arjun988/blender-skills) at `7b6c2b1`, MIT: the loops a face needs.

## Open Graph cards (`packages/og`)

The bundled JetBrains Mono Regular and Bold fonts come from the [JetBrains Mono Project Authors](https://github.com/JetBrains/JetBrainsMono) under the [SIL Open Font License](packages/og/assets/fonts/OFL.txt). The display face is [Inter Tight](https://github.com/google/fonts/tree/main/ofl/intertight), instantiated at weight 800 with FontTools under the [SIL Open Font License](packages/og/assets/fonts/InterTight-OFL.txt). The rat is a monochrome extraction of the NB3 ballpoint illustration on the approved Sheet 2 cover. The cartridge plate is a PNG rendition of [the local cartridge illustration](apps/site/content/cartridges/cartridges-hardware-light.webp).

## Cloudflare Tunnel cartridge

Clan Tails (Bramble) contributed the production tunnel design. The MIT sources are `apps/infra/src/remote-tunnel.ts` lines 1–116 at `f6d8af8c72f80d77c9139ac5e27a42a17b7d49b7`, and `apps/infra/src/tunnel-domain.ts` lines 1–132 and `apps/infra/test/tunnel-domain.test.ts` lines 1–144 at `07f10b162ac1a480f2b5203bcecc135e63a4acad`. `packages/tunnel` adapts the declaration, token-free provider, and ingress tests. It uses per-rule cache operations rather than replacing the shared zone phase. T3 Connect's MIT tunnel implementation was read for comparison only; no code was copied.

Clan Tails (Bramble) also contributed the optional `noStore` header transform, the shared host-rule provider, the in-place migration from an Alchemy `Cloudflare.Ruleset.Ruleset` cache bypass, and three fixes found in its production deploy: an empty `position.after` anchor, a `ref` sent for legacy rules with an implicit reference, and a matching bypass re-patched on every deploy. The patch was written against `af9ed905` and applied unchanged, except for its vendoring note.

## Turbo remote cache

`packages/turbo-cache` now configures the MIT [alchemy-turbo-cache](https://github.com/joelhooks/alchemy-turbo-cache/tree/1350143b26b880513dfdae9a7f09e22b836dca04) package at `v0.1.0`, pinned as `github:joelhooks/alchemy-turbo-cache#1350143b26b880513dfdae9a7f09e22b836dca04`. That package was extracted from rat-stack. The duplicated protocol, state reader and credential handoff source and tests have been removed here; a local adoption test exercises the installed cartridge.

The external package's implementation follows [Turbo's v2.11.9 API client](https://github.com/vercel/turborepo/blob/v2.11.9/crates/turborepo-api-client/src/lib.rs). Its protocol behavior also draws on the MIT [AdiRishi/turborepo-remote-cache-cloudflare](https://github.com/AdiRishi/turborepo-remote-cache-cloudflare/tree/b0aaab5c3063dd5f8d15e38e69398a0c040edcda) at `b0aaab5c3063dd5f8d15e38e69398a0c040edcda`. No upstream router, storage implementation or cron was copied. The external package retains those credits in its own `PROVENANCE.md`.

## Motion (`packages/motion`)

### Penner's easing equations (BSD-3-Clause)

`packages/motion/src/easing.pure.ts` implements Robert Penner's easing equations: quad, cubic, quart, quint, sine, expo, circ, back, elastic and bounce, each in, out and in-out. The formulas are rewritten over normalized progress in [0, 1], not Penner's `(t, b, c, d)` signature. They keep his constants: the back overshoot 1.70158 (scaled by 1.525 for in-out), the elastic periods, and the bounce coefficients 7.5625 and 2.75. Because those constants follow his published code closely, his licence text follows.

[Penner's terms of use](https://robertpenner.com/easing_terms_of_use.html), read 2026-11-02, offer the equations under the MIT License and the 3-Clause BSD License. rat-stack uses them under the BSD License:

Copyright © 2001 Robert Penner

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

- Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
- Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
- Neither the name of the author nor the names of contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

### CSS easing functions

`cubicBezier`, `steps` and the named presets follow the W3C [CSS Easing Functions Level 1](https://www.w3.org/TR/css-easing-1/) definitions of `cubic-bezier()`, `steps()` with its jump positions, `ease`, `ease-in`, `ease-out`, `ease-in-out`, `step-start` and `step-end`. The solver is ours: Newton's method from the input progress, with bisection when the slope flattens or Newton leaves [0, 1]. The golden values in `packages/motion/test/easing.test.ts` come from exact-rational bisection, computed separately with Python's `fractions` module.

### OKLab

`mixColor` in `packages/motion/src/interpolate.pure.ts` uses the OKLab matrices that Björn Ottosson published in [A perceptual color space for image processing](https://bottosson.github.io/posts/oklab/) (2020), which CSS Color 4 also adopts. The sRGB transfer functions follow the sRGB standard as CSS Color 4 states them.

### Spring (idea only)

`packages/motion/src/spring.pure.ts` takes only an idea from effect-motion: a fixed-step semi-implicit Euler integrator, a settle threshold followed by a snap, state held in the Model, and retargeting that keeps position and velocity. effect-motion has no licence, so its code was not opened, copied or paraphrased. The integrator, the substep accounting and the settle rule were written from the physics alone.

## Raw reader table diagnosis

[AugusDogus, PR #121](https://github.com/joelhooks/rat-stack/pull/121) identified that the Foldkit reader uses plain `remark-parse` without GFM table support. The fix replaces published Markdown tables with lists and checks rendered reader HTML. No renderer code from the pull request is copied.

## OpenCode code-mode ideas (MIT)

`packages/capability/src/catalog.ts`, `to-code-mode.ts`, the sandbox adapters, and their tests adapt discovery and execution ideas from [anomalyco/opencode](https://github.com/anomalyco/opencode/tree/dev/packages/codemode), inspected 2026-10-09. Sources: `README.md`, `src/codemode.ts`, and `src/tool-runtime.ts` (blob `f4ccc61d4c49a4f7572906559e5a4e2a11acdec9`).

Budgeted round-robin discovery, weighted paginated search, diagnostics as data, admitted-call accounting, and execution limits are rewritten for our capability contracts. No interpreter, runtime dependency, or OpenAPI adapter is copied. Invocation, approval, and observation remain on rat-stack's existing path.

## Clan Tails code-mode guest hardening

Clan Tails (`clan-tales/desk`) contributed the module checks, guest global isolation, and runtime tests. The builder worked clean-room from Clan Tails' own specification and did not open `kody-hq/kody` (FSL). Kody is credited as a source of ideas only; no Kody source was copied.

## effect-cloudflare-foldkit-template

Source: [just-be-dev/effect-cloudflare-foldkit-template](https://github.com/just-be-dev/effect-cloudflare-foldkit-template), commit `04851db8649501bfaf8d2712429074ba0290a10f` (`04851db`). License: MIT, per the author via Joel, 2026-10-08. The repository has no LICENSE file or manifest license field at that revision.

- `.brain/resources/lore/cache-completed-values.svx` and `scripts/oxlint-plugin-patterns.ts` adapt the lifetime guidance from `docs/architecture.md` (Be explicit about lifetimes) and `docs/guardrails.md` (Request lifetime).
- The rule implementation and its fixtures are ours. The ContentStore example comes from rat-stack PR #64.
- The former Foldkit shell used conventions from `packages/create-foldkit-app/templates/base/FOLDKIT.md` and the document shape in `examples/ssg` at `foldkit@0.167.0` (MIT). The Effect UI shell replaces both.
- The former reader, directory, document-browser, and dev-overlay widgets used `@foldkit/ui` render helpers, following `examples/ui-showcase` at `foldkit@0.167.0` (MIT). The replacement views keep this project's CSS tokens and hot-pink rule.
- `apps/web/test/docs.story.test.ts` and `docs.scene.test.ts` adapt the testing approach from `src/ui/story.test.ts` and `src/ui/scene.test.ts`. They exercise rat-stack's document browser rather than the upstream counter.
- The opt-in tracing composition adapts `src/platform/cloudflare/api.ts` and `src/platform/cloudflare/stack.ts`. It first targeted Alchemy `2.0.0-beta.80` and is now validated against `2.0.0-beta.83`. Its Website adapter builds a tracer per request. Its event-context design also follows Alchemy's `src/Cloudflare/Workers/CloudflareTracer.ts` (Apache-2.0, https://github.com/alchemy-run/alchemy). The local adapter and metadata-dropping policy are rewritten implementations. They use the installed dependency's API and add no exporter or dependency.

## Wiki prose style warnings (MIT)

`apps/site/scripts/wiki-prose-style.ts` adapts the history-word and contrast-framing patterns and quoted-span exclusion from [Tardigrade's documentation lint](https://github.com/clavia-labs/tardigrade/blob/3289804a949a476620dd8c3b55a74ea41415ce01/tools/docs-lint.ts), commit `3289804a949a476620dd8c3b55a74ea41415ce01`.

The Markdown AST masking, warning-only integration, em-dash exclusions, and property tests are ours. No Bun runtime or dependency is imported.

Copyright (c) 2026 Clavia, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Evidence-led feature flags

The flag ladder in core, the Durable Object ledger in `packages/flags`, and `skills/add-a-feature-flag` adapt drovr's flag design at commit `97f3c98efb4af003c3b1de89846560544c62a7ad`.

Source modules: the flags catalog, rung and flip models, ledger port, KV store, and Durable Object ledger. The implementation is rewritten for rat-stack's capability approval service, child-supplied read scope schemas, role names, and pending-before-gate audit lifecycle. No tenant declarations or credential policies are copied.

## Shared waiters

`rat-stack-patterns/shared-waiters` adapts drovr's `tools/oxlint/drovr-layers/shared-waiters.ts` at commit `13f075b3` (drovr #2348). The original rule catches unsafe Deferred and Semaphore construction outside class instances. This implementation uses rat-stack's import resolution, checks module const construction and class fields, and adds Cache, Ref, Queue, Latch, PubSub, PartitionedSemaphore, and TxSemaphore. Only instance fields whose class directly extends the imported Cloudflare DurableObject receive the class-field exemption; static fields and unrelated subclasses do not. There are no inherited path exceptions. Drovr #2344 and #2348 record the cross-request waiter incident: another caller could hang or receive a 503.

The `answer-at-commit` and `bound-in-flight-work-with-keys` principles in `skills/durability/principles/` apply drovr's 2026-10-23 dispatch incident to the shared reference. Their "In rat-stack" sections name the seams rat-stack ships: join delivery, the intake sweep, and the application listing.

## Durability skill references

`skills/durability/SKILL.md` and `skills/durability/references/` merge Switchboard's research drafts of 2026-10-23: the ranked principles, the recovery-owner table, the bibliography, the Effect map, and the request budget. The Effect map was drafted against effect 4.0.5 and rechecked against the pinned 4.0.0 declarations.

## Local deployment driver

`packages/check-harness`, the service-port shape in `packages/deploy/src/deploy-runner.ts`, and `skills/ship` are ported from drovr (badass-courses), commit `6bfe63508539ee289564c4ef6a5768e26dca60b7`.

Source paths: `packages/check-harness`, `packages/release-train/src/services/deploy-runner.ts`, `packages/release-train/src/services/alchemy-release.ts`, and `skills/ship`.

The port removes project-specific orchestration. Deployment policy, the local Alchemy adapter and rat-stack smoke checks are new here.

## Lucide icons (ISC)

The inline bot SVG in the copy prompt in `apps/site/scripts/document-html.ts` comes from [Lucide's bot icon](https://github.com/lucide-icons/lucide/blob/main/icons/bot.svg). The arrow after outgoing links in `apps/site/src/rat.css` is [Lucide's arrow-up-right icon](https://github.com/lucide-icons/lucide/blob/main/icons/arrow-up-right.svg).

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## Media

| File | Origin | Notes |
| --- | --- | --- |
| `apps/site/content/tokenmaxx/snes-sfam-cartridges.jpg` | [Evan-Amos, Wikimedia Commons](https://commons.wikimedia.org/wiki/File:SNES-SFAM-Cartridges.jpg), [public domain (PD-self)](https://commons.wikimedia.org/wiki/Template:PD-self) | Photograph of a Super NES cartridge above a Super Famicom cartridge, 13 October 2011. Author's worldwide public-domain release verified on the Commons file page. Resized from 3720 × 1980 to 1400 × 745, JPEG quality 85; metadata stripped. Served at `/lore/cartridges/snes-sfam-cartridges.jpg`. |

## Rule limits worth knowing

`xstate-effect/no-inline-effect` flags an Effect created inside an inline enqueue callback or passed inline to `enq.spawn(...)`. It matches the enqueue parameter by name (`enq` or `enqueue`) and recognizes an Effect only by its root identifier `Effect`. So `enq(() => Effect.log("x"))` is reported, but an Effect from a helper (`enq(() => makeEffect())`), a renamed namespace import, or a `Stream` or `Layer` root is not. Widening it needs type information. | `scripts/oxlint-plugin-patterns.ts`, `no-hand-rolled-surface` and `no-browser-globals-on-server` in `scripts/oxlint-plugin-boundaries.ts` | [foldkit/foldkit](https://github.com/foldkit/foldkit) `packages/oxlint-plugin-foldkit` at `95fed7f`, MIT | Rule ideas translated to rat-stack's nouns and rewritten on `@oxlint/plugins`; no code copied. Mapping in `.brain/archives/projects/rat-devtools.svx`. | | `packages/devtools` | [foldkit/foldkit](https://github.com/foldkit/foldkit) `packages/devtools-mcp` at `95fed7f`, MIT | Tool shapes, path alphabet, and summary format follow Foldkit's devtools MCP; the implementation is ours. |

## Worker autonomy ladder

The "Worker autonomy ladder" section in `AGENTS.md`, its note in `VISION.md`, and `skills/rat-stack-mode/principles/own-your-wait.md` take their shape from [badass-courses/drovr#2362](https://github.com/badass-courses/drovr/pull/2362). The text is rewritten for the rat-stack template; no drovr-specific gates are copied.

## t3code agent docs (MIT)

These files adapt ideas from [pingdotgg/t3code](https://github.com/pingdotgg/t3code/tree/bf1adc825c) at `bf1adc825c`, MIT, Copyright (c) 2026 T3 Tools Inc. The text is rewritten for rat-stack's principals, surfaces and tests; no code is copied.

- `SECURITY.md` follows the structure of t3code's `SECURITY.md`: a one-paragraph model, a principals table, numbered real-finding criteria, an intended-behaviour list, and triage that names the precondition first and ranks severity by what the actor must already hold. Some triage lines stay close to t3code's wording: reading tests as evidence of intent, following a claim to its effect, checking the reported commit against `main`, treating attachments as untrusted, and fixing findings rather than filing them.
- `skills/rat-stack-mode/principles/hit-every-surface.md` adapts the "Hit every surface" list in t3code's `AGENTS.md`, including its reverse-states rule, "every way in needs a way out", and "a one-way door is a bug".
- The keep bar in `skills/test-behaviour/SKILL.md` and the "Fix proof is not a permanent test" section of `.brain/resources/lore/tests-that-earn-their-place.mdfx` adapt t3code's `docs/internals/15_testing.md`. "Proof is not a permanent test" and "zero new tests is a valid outcome" follow its wording.
- The alternating A B B A order and A/A noise floors in `skills/rat-stack-mode/principles/measure-real-limits.md` and `skills/profile-a-worker/SKILL.md` adapt t3code's `docs/internals/16_performance-regressions.md`. The worked example is rat-stack's own.

The t3code licence:

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Workload identity (`packages/workload-identity`, MIT)

`packages/workload-identity/src/github.ts` and `src/identify-caller.ts` adapt the GitHub check in [ericclemmons/effect-ci](https://github.com/ericclemmons/effect-ci/blob/81e9dbd849b4889528391e51efd3bb104be5ecf2/packages/cloudflare-oidc/src/auth.ts) `packages/cloudflare-oidc/src/auth.ts` at `81e9dbd849b4889528391e51efd3bb104be5ecf2`. Taken from it: `RS256` only, a ten-minute maximum age, the required claims, grants that pin GitHub's numeric owner and repository ids with the ref and workflow file, and errors made of fixed words.

Changed here: no wildcard repositories, refs or workflows; an allow-list of events instead of a deny-list; the environment is pinned too; a reusable workflow is refused unless the grant names it; and an unreachable issuer is reported apart from a refusal. The Cloudflare token calls were not copied. The Vercel and Supabase checks are ours.

Copyright (c) 2026 Eric Clemmons

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Judge Router cartridge (`packages/judge-router`)

`packages/judge-router` generalizes the rules-first bounded-decision routing pattern proven in Joel's Front-Desk router (`Judge` service shape, `canonical-reverse-mean-v1` option averaging, claim-before-spend atomic admission with zero retry on `pending` or `429`, pinned `jev-1.13.0` verification, and separated cohort scorecards with exact Clopper–Pearson intervals and planted-bug mutation checks). Rewritten from scratch for Rat Stack's Effect 4.2, Spock 0.18.0, and L1–L7 cartridge laws with synthetic fixtures only.
