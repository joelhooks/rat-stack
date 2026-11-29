# MDFX v0.3 compiler surface

`@rat-stack/mdfx` compiles Markdown and a registry of Schema-checked components. It does no file I/O. A host owns the registry, component implementation, and output. The parser does not select a grammar by extension: `.mdfx` and `.svx` input use the same checks.

## Grammar

- CommonMark plus GFM. A leading `---` line, optionally after a BOM, starts YAML frontmatter; close it with another `---` line. Frontmatter is a mapping of string keys to JSON-compatible values, without aliases. An empty mapping is the default.
- An alert starts a blockquote with `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, or `> [!CAUTION]`. Put the uppercase label on its own quote line. Unknown tones, lowercase spellings and trailing content produce `BadAlert`. The rest of the quote is Markdown.
- A component uses a registered PascalCase name: `<Name a="x" />`, or `<Name a="x">` and `</Name>` around Markdown. Each tag takes one line, indented by zero to three spaces. Components sit at the document level or directly inside another component, not inside Markdown lists, table cells, or blockquotes except as described in [Nested placement](#nested-placement).
- Attributes have unique names and single- or double-quoted string values. HTML character references decode before the props Schema runs. Duplicate keys, unquoted values, `{expression}` values, and spreads are errors. Braces within quotes are literal data.
- Ordinary HTML follows CommonMark. `<script>`, `<style>`, Svelte directives, and brace expressions outside literal Markdown contexts are errors. Put example syntax in code spans or code blocks. An unmatched ordinary brace is literal prose; an unclosed Svelte directive such as `{#if` is an error. Both the Markdown projection and the Svelte projection emit literal prose braces as entities. Link URLs, image URLs, titles and image alt text cannot contain braces, even when escaped in Markdown or written as entities. Use percent-encoding for URL braces. MDFX is a format validator, not an HTML sanitizer; render trusted content or apply a separate HTML policy.

## Block anchors

End a heading or paragraph with `{#id}`, for example `A standalone claim. {#Claim_1}`. Whitespace before the marker is optional; the marker can sit on a paragraph continuation line. IDs match `[a-zA-Z][\w-]*` and can appear once per document. A marker on a list item's first paragraph anchors the whole item; a marker on a later paragraph anchors that paragraph. Heading markers intentionally set the explicit ID instead of including the marker in the legacy generated slug.

Invalid or misplaced markers produce `BadAnchor`; a repeated ID produces `DuplicateAnchor`. Unlike Wiki 2B, MDFX rejects `A {#a} {#b}` rather than leaving the first marker in prose. Put alert anchors on body paragraphs, not the tone label. The SVX converter reports these as unconvertible. Code spans and code blocks keep markers literal. A lone keyword ID such as `{#if}` is an anchor in a valid position; `{#if condition}` is a Svelte expression and is rejected.

The compiler removes the marker from the text and attaches `data.mdfxAnchor.id` and `data.hProperties.id` to the owning block. HTML renderers can use the latter as an element ID. Plain Markdown omits the anchor; the SVX converter leaves it in source.

## Registry and nodes

```ts
import { defineMdfxRegistry, parseMdfx } from "@rat-stack/mdfx";
import type { MdfxBindings } from "@rat-stack/mdfx";
import { Schema } from "effect";

const registry = defineMdfxRegistry({
  Count: {
    props: Schema.Struct({ value: Schema.NumberFromString }),
    children: "none",
    text: ({ value }) => `Count: ${value}`,
  },
  Panel: { props: Schema.Struct({}), children: "markdown" },
});

const render = {
  Count: ({ value }) => value.toFixed(0),
  Panel: (_props, children) => `${children.length} blocks`,
} satisfies MdfxBindings<typeof registry, string>;

const document = parseMdfx('<Count value="2" />', {
  registry,
  sourcePath: "example.mdfx",
});
```

Schemas decode synchronously without services and reject excess props. `children: "none"` rejects a nonempty Markdown body. An optional `text` function receives decoded props and must be pure and total. Use `MdfxBindings` to check that a renderer has every registered name and accepts each name's decoded prop type. This type does not register or run the renderer.

`parseMdfx(source, { registry, sourcePath })` returns `Effect<MdfxDocument, MdfxDiagnostics>`. The document holds `frontmatter` and an mdast `root` with source positions. Two node types extend mdast:

- `MdfxCallout`: `{ type: "mdfxCallout", tone, children }`, where `tone` is one of the five lowercase alert names.
- `MdfxComponent`: `{ type: "mdfxComponent", name, props, children, data }`. `props` holds the decoded value. In a heterogeneous tree, narrow it with the matching schema before dispatching. `data` holds the input `attributes`, whether the tag was `selfClosing`, and the optional `text` projection.

`mdfxPlainText(document)` emits canonical Markdown, without frontmatter. An alert becomes a labelled blockquote; a component contributes its text projection or its Markdown children. By default it includes every component. Pass `{ include: (component) => component.name !== "HumanOnly" }` to omit a component and its subtree before projection. The host owns that audience policy. The rat-stack registry is available as `ratStackMdfxRegistry` from `@rat-stack/mdfx/rat-stack`. Its component names and props match the site's migration manifest. It uses only alert syntax for callouts.

The registry also supports both Wiki `Ref` forms. Use `<Ref target="/path#id" />` for a block, `<Ref target="/path" />` for a page, or `<Ref target="#id" />` for a local block. The legacy `<Ref page="/path" id="id" />` form still requires both attributes; do not mix the two forms. Plain Markdown preserves the target as text.

### Nested placement

A registry entry may declare `placement: "nested"` only with `children: "none"`. An opted-in component may appear on its own line as a self-closing tag directly inside a Markdown list item or blockquote. It takes the same quoted, schema-checked props as a top-level tag. Rat-stack opts in only `Ref`. Other components cannot appear inside Markdown containers.

## Diagnostics and conversion

`MdfxDiagnostics.diagnostics` contains errors in source order. Each has `code`, `sourcePath`, `line` and `column` (both one-based; a leading BOM counts as column 1), and `message` (`What. Why. Fix: step.`). A prop error also has `schemaPath`, an array of path segments.

Unknown block tags and unknown tags with attributes are `UnknownTag` errors. A registered tag in prose is `InlineComponent`. An unregistered bare PascalCase `<Word>` in prose is `Placeholder`; wrap it in backticks. The parser also reports malformed or unmatched tags, forbidden tags, Svelte expressions, unexpected children, and invalid YAML or props. It collects errors across the document and does not return a partial tree on failure.

`svxToMdfx(source, { registry, sourcePath? })` returns `{ output, changes, unconvertible }`. It wraps unregistered placeholders only in Markdown text contexts and escapes the opening bracket of a malformed alert (`\[!`) so the legacy callout remains an ordinary quote. It leaves registered tags, code and raw HTML unchanged. A placeholder inside raw HTML remains unconvertible: a backtick is not a code-span delimiter there. `changes` lists `{ line, before, after }` for each text edit. `unconvertible` lists the other diagnostics, using original line and column numbers. The output still contains the offending source; a caller must not treat it as ready to publish. It validates proposed edits again. If they introduce a new failure or still leave an editable placeholder, it returns the original source and diagnostics. A conversion with no diagnostics parses as MDFX; running the converter again applies no further edits. This package does not rename or rewrite files.

## Inspection for aggregating hosts

Use `inspectMdfx(source, options)` to aggregate build diagnostics. A valid result has `valid: true`, a `document`, and an empty `diagnostics` array. An invalid result has `valid: false` and diagnostics. It exposes a branded `partial` tree only if every diagnostic is `DuplicateAnchor`. That tree keeps the first block's ID, so a host can still resolve links and report missing targets. Other failures expose no tree.

An invalid result must still fail the build. For publishing, use `parseMdfx`; it never returns a partial tree.

## Svelte host binding

The host discovers its `.brain/components/<Name>.svelte` files and loads each optional sibling `<Name>.schema.ts`. The host passes `[{ name: "Name", props: loadedSchema }]` to `mdfxRegistryFromSvelte`. Without `props`, the entry accepts `Record<string, string>`. The builder does no discovery or imports of its own. The host still binds each name to a Svelte component in its own compiler or layout.

A Svelte host must install both plugins in this order:

```ts
mdsvex({
  remarkPlugins: [[remarkMdfx, { registry, emit: "svelte" }]],
  rehypePlugins: [rehypeMdfxEscape],
});
```

Run `remarkMdfx` before other user remark transforms and `rehypeMdfxEscape` after any slug and table-of-contents plugins. The remark plugin reparses the original VFile with its own CommonMark and GFM parser and replaces `tree.children`. Earlier child edits, including mdsvex 0.12.7's default smartypants transform, are discarded. Existing VFile data survives, including mdsvex frontmatter and layout selection. The plugin adds `file.data.mdfxFrontmatter`.

The remark plugin emits raw component tags with escaped literal string attributes. It leaves ordinary prose and brace-free inline code visible to heading and TOC readers. Brace-bearing prose and code use literal entities; brace-bearing fenced code is emitted as literal HTML code without syntax highlighting. Alerts emit as labelled blockquotes. Invalid input prevents emission.

mdsvex 0.12.7 uses `allowDangerousCharacters: true` in its HTML serializer. Without the terminal pass a literal `<` in prose can reach Svelte as markup. `rehypeMdfxEscape` encodes ampersands, angle brackets, and braces in HAST text as raw entities for that final serializer. It does not change raw nodes, element names, or properties. MDFX is not an HTML sanitizer; the host still owns its raw HTML and link policy.

For a unified host that consumes MDFX nodes itself, omit `emit` and register `remarkMdfx({ registry, sourcePath? })` via `processor.use(remarkMdfx, options)` after its Markdown parser and before any user transform. It replaces the root's children with validated MDFX nodes, puts frontmatter in `file.data.mdfxFrontmatter`, and throws `MdfxDiagnostics` on failure. A renderer must handle the two custom node types before serializing HTML or Markdown.

Run `pnpm --filter @rat-stack/mdfx test` for the parser, codemod, registry, and Svelte markup round trip. The package does not depend on mdsvex. Run `node packages/mdfx/scripts/measure-corpus.ts .brain` from the workspace (or supply another Brain root) to print the read-only SVX corpus counts and the full exception list.
