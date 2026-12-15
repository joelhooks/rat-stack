---
name: write-a-wiki-page
description: Write or revise public wiki pages with short prose, cited claims, meaningful visuals, and pinned code snippets.
plain: "Write short plain prose, add a visual only when it explains, quote code from pinned source, and cite each claim."
diagram: |-
  1 choose the kind
  2 write short prose
  3 visual if it explains
  4 quote pinned code
  5 link and cite claims
  6 check components
  7 finish
---

# Write a wiki page

Write one useful page from checked sources. Keep claim titles and quoted voice. Do not invent facts to complete a page.

## Author MDFX pages

Put new Brain pages in `.mdfx` files. Existing `.svx` pages still load, but they follow the same strict MDFX grammar. `.md` guides keep the Markdown rules. Don't keep both Brain suffixes for one stem: they own the same route.

- Escape literal prose braces as `\{` and `\}`. Code spans and fenced code blocks keep braces as written. Don't put Svelte expressions in Brain pages.
- Put `{#my-id}` at the end of a heading or paragraph, including a paragraph in a quote or callout body. On a list item's first paragraph the ID belongs to the list item; on later paragraphs it belongs to the paragraph. Start the ID with a letter, then use letters, digits, underscores, or hyphens. Don't put markers mid-paragraph or in callout labels. IDs must be unique per page.
- Put `<Ref page="/lore/example" id="stable-claim" />` on its own line. Use `target="#stable-claim"` for a same-page reference, or `target="/lore/example#stable-claim"` for a cross-page reference. Don't mix `target` with `page` and `id`.
- Unknown components, invalid props, stray expressions, and duplicate IDs fail the build. Fix the reported file and line rather than suppressing the diagnostic.

Preview a migration with `node scripts/mdfx-convert.ts --dry-run .brain`. Then run `node scripts/mdfx-convert.ts .brain`. The converter only accepts a real `.brain` directory and skips `.git`, `node_modules`, and symlinks. It never replaces an existing `.mdfx` file. Read the per-file report if the command exits nonzero; it keeps processing other files after an individual conversion fails.

## 1. Choose the kind

- **Lore**:
  - Source: `.brain/resources/lore/<slug>.mdfx`
  - Rule: Use a claim title and `group: idea`, `concept`, `source`, or `person`.
- **System**:
  - Source: `.brain/areas/<slug>.mdfx`
  - Rule: Use `group: system`. Include What it does, The standard, and How to check.
- **Skill**:
  - Source: `skills/<name>/SKILL.md`
  - Rule: Match directory and frontmatter `name`. Give the skill a distinct triggering description.
- **Resource**:
  - Source: `.brain/resources/`
  - Rule: Keep reference material here. Check publication wiring. Use clean `/resources/<slug>` links, not `.mdfx` or `.svx` source URLs.
- **Glossary**:
  - Source: `glossaryDefinitions` in `apps/site/scripts/content-lib.ts`
  - Rule: Declare a term, its own definition, and a teaching page. The generator builds `/glossary`.

Use `title`, `description`, `group`, `terms`, and `sources` for lore and systems. Copy a nearby page's field shape.

Use one H1 per rendered view. Lore and system titles come from frontmatter; do not repeat them as body H1s. Skills include their own H1.

Lore and system directories are discovered without per-page registration. Skills are discovered too, but need a group in `skillGroups` in `apps/site/scripts/generate-content.ts`.

## 2. Write short prose

Lore and system pages use low prose, about 80% ASD-STE100 Simplified Technical English. This is a house style, not certification.

- Aim for 20 words per sentence. Keep descriptive sentences within 25 words.
- Put one idea in each sentence.
- Use active voice and present tense where the facts allow it.
- Use the same glossary term for the same thing.
- Prefer lists to dense paragraphs.
- Give one instruction per step.
- Remove idioms and filler.
- Keep lore titles as claims. Keep Joel's voice unchanged inside quotes.
- Be plain and strict, not robotic.
- Keep historical observations dated. Do not turn observations into guarantees.

Before:

> The schema is used by the handler in order to ensure that input is decoded before dispatch can take place.

After:

> The handler decodes input with the schema before dispatch.

A schema defines accepted values and their runtime checks. A handler implements an action on the server.

Generation warns on sentences above 25 words and paragraphs above four sentences in lore and systems. It also warns on history wording, contrast hedges, and em dashes. Warnings show `file:line`, the count, and the limit. The generator prints a total too.

The check reads parsed prose, including list paragraphs. Style rules skip quoted spans, blockquotes, code, links, tables, and frontmatter. Length rules still count link labels. Warnings never fail the build. Fix new warnings or explain why they remain.

### The jargon onion

Joel, 2026-11-15, 9:22 a.m. Pacific:

> the homenpage shoild be as jargon free as possible and we have a "jargon onion" such that explorers learn the jargon and are exposed to impl and complexitybover time we dont require full assimilation but offer it as a path

In practice:

- Keep the homepage free of unexplained terms.
- Let deeper pages introduce the terms and implementation details they need.
- Link each term to its glossary entry on first use.

## 3. Use a visual when it explains something

- **Flow or topology**: Fenced box-drawing diagram
- **Trade-off or state**: List. Do not write Markdown tables in published content. Tables inside fenced code examples may stay.
- **Logic**: Pseudocode
- **File placement**: Shallow tree

Keep diagrams below 80 columns. Give each visual one or two nearby sentences. Add a **What to notice** line only when the point is not obvious from those sentences. Remove decorative visuals.

Write for a person first. Avoid hedged 'X, not Y' asides and narration about sources.

## 4. Quote code from its source

Follow [Code snippets quote a pinned source](/lore/code-snippets). Author Markdown fences, not `<Code>` elements.

Metadata accepts:

- An optional language.
- Whitespace-separated `key=value` or `key="quoted value"` pairs.
- JSON string escaping inside double quotes.
- At most one highlight set, such as `{3,5-7}`.
- Only `repo`, `path`, `at`, `lines`, `title`, and `nocheck` keys.

A small authored example may have a body:

````markdown
```ts {2} title="answer.ts"
const answer = 42;
export { answer };
```
````

The highlight uses the inline example's line numbers.

Every TypeScript fence without `path` in a published page typechecks in `pnpm check`. The content build writes each one to `apps/site/dist/doc-fences/<source>/L<line>.ts` as its own module, and `apps/site/tsconfig.doc-fences.json` checks the directory. Import everything the example uses. When an example is a fragment or a template, quote the real file with `path`, or add `nocheck="<reason>"`. The content build logs each opt-out with its page and line.

A source reference has an empty body. This fence quotes the shipped SHA check:

```ts repo=rat-stack path=packages/code-snippets/src/scanner.ts at=a646f7ffd00273d85fbe1d905d9cdb194fdc0f60 lines=180-190 {189} title="The pin is forty lowercase hexadecimal characters"

```

`at` names the immutable revision. `{189}` uses the original file's line number.

For a reference:

1. Choose a registered repository id. The default is `rat-stack`.
2. Choose a repository-relative path without traversal, empty segments, dots, or colons.
3. Set `at` to a full 40-character lowercase commit SHA.
4. Set `lines` to positive, ordered, non-overlapping inclusive ranges.
5. Keep highlights inside the selected ranges.
6. Remove all body text.

Configured fences show at most 25 source lines. This includes inline fences with metadata. Collapsed gaps do not count. Ordinary fences without metadata are not subject to this cap.

Explicit language wins. Otherwise, a referenced extension selects it. An unmapped extension or unlabelled inline fence defaults to Markdown.

`svx` maps to Markdown; `txt` maps to text. `javascript` is accepted explicitly. Unknown explicit languages fail; use `text` for uncoloured code.

Drift warnings compare selected pinned lines with HEAD. They do not replace the pin or fail the build. Review changes before updating a SHA.

Generation reads local Git objects offline. A shallow clone must contain each pin. Run `pnpm sources:fetch` as an explicit bootstrap when objects are missing. Template children need this once after repository creation.

### Repair errors

Diagnostics print source path, line, tag, repository, file, SHA, ranges, and repair text. Example:

```text
page.mdfx:7 [CodeUnknownKey] rat-stack:<inline>@<inline> lines=all; Unknown key bogus; use repo, path, at, lines, title or nocheck.
```

Fix the fence at the first path and line. The remaining context describes the requested source.

Read `packages/code-snippets/test/pipeline.test.ts` and `git.test.ts` for these messages. Example numbers describe test fixtures.

- **`CodeInvalidProps`**:
  - Real repair message: "Add path for a pinned reference, or remove repo/at/lines."
  - Meaning and fix: Complete the partial reference or use an inline example.
- **`CodeUnknownKey`**:
  - Real repair message: "Unknown key bogus; use repo, path, at, lines, title or nocheck."
  - Meaning and fix: Remove the unsupported key.
- **`CodeDuplicateKey`**:
  - Real repair message: "Remove duplicate title."
  - Meaning and fix: Keep one value per key and one highlight set.
- **`CodeMalformedMeta`**:
  - Real repair message: "Close the highlight set with }."
  - Meaning and fix: Repair syntax. Quoted values must close too.
- **`CodeBodyWithReference`**:
  - Real repair message: "Remove the fence body; path references read their content from Git."
  - Meaning and fix: Remove copied text.
- **`CodeUnknownRepo`**:
  - Real repair message: "Use an id from the configured repository registry."
  - Meaning and fix: Choose a registered id.
- **`CodeRepositoryConfigInvalid`**:
  - Real repair message: "[CodeRepositoryConfigInvalid] Configure repositories as {id, adapter, location, linkTemplate?}."
  - Meaning and fix: Repair the registry entry.
- **`CodeMissingCommit`**:
  - Real repair message: "Commit bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb isn't in rat-stack's local objects. Run pnpm sources:fetch (template children: once, after creating the repo)."
  - Meaning and fix: Check the SHA, then fetch missing history.
- **`CodeMissingPath`**:
  - Real repair message: "File is not a blob at this commit; correct path or at."
  - Meaning and fix: Check the file at that revision.
- **`CodeSourceUnavailable`**:
  - Real repair message: "Git objects are unavailable; run pnpm sources:fetch or use a full clone containing the pinned history."
  - Meaning and fix: Restore access to the objects.
- **`CodeInvalidRanges`**:
  - Real repair message: "Order lines without overlaps, such as 3,5-7."
  - Meaning and fix: Sort ranges and remove overlap.
- **`CodeRangeOutOfBounds`**:
  - Real repair message: "File has 48 lines; range 40-62 ends past it. Choose lines within the file."
  - Meaning and fix: Select lines within this revision.
- **`CodeHighlightOutsideRanges`**:
  - Real repair message: "Highlighted line 5 is not shown; highlight only visible lines."
  - Meaning and fix: Select that line or remove its highlight.
- **`CodeLineCapExceeded`**:
  - Real repair message: "26 visible lines exceeds the 25-line cap; choose a shorter excerpt."
  - Meaning and fix: Reduce visible lines.
- **`UnknownLanguage`**:
  - Real repair message: "Unknown language nonexistent; use an active-engine language or explicit text."
  - Meaning and fix: Correct the language or choose `text`.
- **`CodeHighlightFailed`**:
  - Real repair message: "Highlighter could not tokenize this file; check the language and source encoding."
  - Meaning and fix: Check the file and engine adapter.
- **`SourceFetchUnknownRemote`**:
  - Real repair message: "Configure remote for this repository before running pnpm sources:fetch."
  - Meaning and fix: Configure the bootstrap remote.
- **`SourceFetchMissingCommit`**:
  - Real repair message: "The configured remote has no requested SHA; correct at or remote."
  - Meaning and fix: Check the revision and remote.
- **`SourceFetchOffline`**:
  - Real repair message: "Fetch failed; check the configured remote, authentication and connectivity, then retry pnpm sources:fetch."
  - Meaning and fix: Repair connectivity or credentials before retrying.

`CodeInvalidProps` also reports "Pin at to a full 40-character lowercase commit SHA." Use a SHA, not a branch or tag.

`CodeBuildFailed` collects formatted failures. Its message joins them with newlines; it adds no separate repair sentence. Fix every reported fence before emission.

Check the exact-message tests when diagnostics change. Do not present a paraphrase as an exact quote.

## 5. Link claims and cite evidence

- Add only search terms the page supports in frontmatter `terms`.
- Declare glossary terms separately, with a plain definition and a teaching page. Empty definitions, copied page summaries, and duplicate terms fail the build.
- Use explicit links for claims and next actions.
- Use `<Ref page="/lore/source-page" id="claim"/>` for a checked block reference. The target needs that block id.
- Review backlinks for context. Unlinked mentions suggest connections; they are not citations.
- Add bibliography entries for factual sources.

A linked entry has `url`, `title`, `publisher`, `note`, and `accessed`. Its `kind` defaults to `linked`.

An authorized recorded source uses `kind: recording`, `title`, `recordedAt` (ISO date), and `note`. It has no URL. Keep private recording links and identifiers out of public files. Both views show its title and date without a link.

The note says what the source supports. Recording entries do not supply deck references; add a checked public source for those.

Cite exact revisions for code. Keep sourced content within its evidence. Mark missing evidence rather than adding plausible claims.

### Revisit a recommendation

When a real question changes how you would guide someone, update the review for its page in `apps/site/scripts/garden.ts`. Write the question in the reader’s words. Explain the decision and link the implementation, the test that would catch a mistake, or the exception that changes the advice. Pin code links to a commit.

Use `Exploring` for an open question, `Trying` for a trial, `Adopted` for a choice we use and `Established` when you can show the evidence. Record the concern when `Reconsidering` and the replacement when `Retired`. Change the review date only after checking the evidence. Keep private app names, reports and links out of the public graph.

The same review supplies the page, the graph and the search question. Reviews marked `home: true` appear with their answers under **Questions this code answers** on the home page. Check the answer in both HTML and Markdown, then try the reader’s words in search.

## 6. Check components and disclosure

Use `apps/site/scripts/component-registry.ts`. Every component needs human and agent renderers. Read the agent view; do not assume a visual carries its meaning there.

Registry renderers in Mischief derive both views from one CodeSnippet model. Git and Shiki stay build-only. Ship page content as static assets. Keep it out of new Worker route handlers.

Hot pink is the only accent. Use it for at most one thing per screen, plus focus. Links, headings, tables, and tier cells never use pink.

Use plain class and id names. Avoid ad-like names such as `ad-banner`, `advertisement`, `sponsored`, or `promo-banner`.

Never name the email delivery partner or list vendor in public prose. Describe the job generically. Keep private paths, host names, credentials, and customer data out of pages and examples.

## 7. Finish

1. Run `pnpm install --frozen-lockfile` before gates after any dependency change.
2. Run `pnpm --filter @rat-stack/site generate`.
3. Read all prose and source-drift warnings.
4. Run `pnpm turbo run check test build`.
5. Read the generated HTML view.
6. Read the generated Markdown view.
7. Verify one H1 per view.
8. Compare each pinned excerpt with its Git object.
9. Check glossary links, block references, citations, and the bibliography.
10. Record checks and any explained warnings before committing.

Fix failures without weakening the fence: compiler checks, lint rules, and hooks that reject prohibited code and shortcuts. Verify deployment separately from the build.
