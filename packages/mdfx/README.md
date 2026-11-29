# MDFX v0

`@rat-stack/mdfx` compiles Markdown and a registry of Schema-checked components. It does no file I/O. A host owns the registry, component implementation, and output. The parser does not select a grammar by extension: `.mdfx` and `.svx` input use the same checks.

## Grammar

- CommonMark plus GFM. A leading `---` line starts YAML frontmatter; close it with another `---` line. Frontmatter is a mapping of string keys to JSON-compatible values, without aliases. An empty mapping is the default.
- An alert starts a blockquote with `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, or `> [!CAUTION]`. Put the label on its own quote line. The rest of the quote is Markdown.
- A component uses a registered PascalCase name: `<Name a="x" />`, or `<Name a="x">` and `</Name>` around Markdown. Each tag takes one line, indented by zero to three spaces. Components sit at the document level or directly inside another component, not inside Markdown lists, table cells, or blockquotes.
- Attributes have unique names and single- or double-quoted string values. HTML character references decode before the props Schema runs. Duplicate keys, unquoted values, `{expression}` values, and spreads are errors. Braces within quotes are literal data.
- Ordinary HTML follows CommonMark. `<script>`, `<style>`, Svelte directives, and brace expressions outside literal Markdown contexts are errors. Put example syntax in code spans or code blocks. MDFX is a format validator, not an HTML sanitizer; render trusted content or apply a separate HTML policy.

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

`mdfxPlainText(document)` emits canonical Markdown, without frontmatter. An alert becomes a labelled blockquote; a component contributes its text projection or its Markdown children. The host still owns audience filtering, including `HumanOnly`. The rat-stack registry is available as `ratStackMdfxRegistry` from `@rat-stack/mdfx/rat-stack`. Its component names and props match the site's migration manifest. It uses only alert syntax for callouts.

## Diagnostics and conversion

`MdfxDiagnostics.diagnostics` contains errors in source order. Each has `code`, `sourcePath`, `line` (one-based), and `message` (`What. Why. Fix: step.`). A prop error also has `schemaPath`, an array of path segments.

Unknown block tags and unknown tags with attributes are `UnknownTag` errors. A registered tag in prose is `InlineComponent`. An unregistered bare PascalCase `<Word>` in prose is `Placeholder`; wrap it in backticks. The parser also reports malformed or unmatched tags, forbidden tags, Svelte expressions, unexpected children, and invalid YAML or props. It collects errors across the document and does not return a partial tree on failure.

`svxToMdfx(source, { registry, sourcePath? })` returns `{ output, changes, unconvertible }`. It wraps unregistered prose placeholders in code spans and leaves registered tags and the rest of the source in place. `changes` lists `{ line, before, after }` for each text edit. `unconvertible` lists the other diagnostics, using original line numbers. The output still contains the offending source; a caller must not treat it as ready to publish. Running the converter again applies no further changes. This package does not rename or rewrite files.

## Svelte host binding

The host discovers its `.brain/components/<Name>.svelte` files and loads each optional sibling `<Name>.schema.ts`. The host passes `[{ name: "Name", props: loadedSchema }]` to `mdfxRegistryFromSvelte`. Without `props`, the entry accepts `Record<string, string>`. The builder does no discovery or imports of its own. The host still binds each name to a Svelte component in its own compiler or layout.

Add `[remarkMdfx, { registry, emit: "svelte" }]` as the first user remark transform in mdsvex. This plugin validates the original VFile and replaces its parsed children. It emits raw `<Name a="x">` and `</Name>` nodes around ordinary Markdown children (or `<Name a="x" />`), with escaped literal attributes. It emits original string props for Svelte, not decoded JS values or expressions. The Svelte component can decode them again when it needs non-string props. Alerts emit as labelled blockquotes. An unknown name or invalid prop stays an error and prevents emission.

For a unified host that consumes MDFX nodes itself, omit `emit` and register `remarkMdfx({ registry, sourcePath? })` via `processor.use(remarkMdfx, options)` after its Markdown parser and before any user transform. It replaces the root's children with validated MDFX nodes, puts frontmatter in `file.data.mdfxFrontmatter`, and throws `MdfxDiagnostics` on failure. A renderer must handle the two custom node types before serializing HTML or Markdown.

Run `pnpm --filter @rat-stack/mdfx test` for the parser, codemod, registry, and Svelte markup round trip. The package does not depend on mdsvex.
