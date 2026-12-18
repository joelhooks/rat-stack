import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Drift, codeIdentity, prepareCode } from "@rat-stack/code-snippets";
import type { CodeSnippet } from "@rat-stack/code-snippets";
import { plainLayer } from "@rat-stack/code-snippets/plain";
import { Context, Effect, FileSystem, Layer, Schema } from "effect";
import { expect } from "vitest";

import { collectBuildFences } from "../scripts/code-inputs.ts";
import { codeComponent, collectCodeFences } from "../scripts/code-pipeline.ts";
import {
  assertAgentPointerLayout,
  createComponentRegistry,
  renderAgentPage,
  renderSvxMarkdown,
} from "../scripts/component-registry.ts";
import type { ComponentRegistry } from "../scripts/component-registry.ts";
import { ContentBuildError } from "../scripts/content-error.ts";
import { openGitSnapshot } from "../scripts/git-snapshot.ts";
import { renderMarkdownHtml } from "../scripts/markdown-html.ts";
import { peerComponentRegistry, peerPins, PeerRows } from "../scripts/peers.ts";
import {
  contentLinkHrefs,
  frontmatterData,
  htmlTokens,
  parseContentMarkdown,
  stripHtmlComments,
  visitContentNodes,
} from "../scripts/svx-ast.ts";
import { llmsFullText, llmsText } from "./content-fixture.js";
import {
  authMarkdown,
  homeDocumentHtml,
  homeMarkdownTemplate,
  glossaryIndexMarkdown,
  glossaryIndexDocumentHtml,
  skillIndexMarkdown,
  skillIndexDocumentHtml,
  loreIndexMarkdown,
  loreIndexDocumentHtml,
  systemsIndexMarkdown,
  systemsIndexDocumentHtml,
  tokenmaxxMarkdown,
  tokenmaxxDocumentHtml,
  lawSources,
  skillSources,
  loreSources,
} from "./generated-content.js";

it.effect(
  "keeps audience content inside native HTML wrappers as one HTML block",
  () =>
    Effect.sync(() => {
      const targets: readonly ["human", "agent"] = ["human", "agent"];

      for (const target of targets) {
        const markdown = renderSvxMarkdown(
          "<div>before <HumanOnly>human</HumanOnly><AgentOnly>agent</AgentOnly> after</div>",
          target
        );

        expect(markdown.trim()).toBe(`<div>before ${target} after</div>`);
        expect(
          renderMarkdownHtml(markdown, { sourcePath: "wrapper.svx" })
        ).toBe(`<div>before ${target} after</div>`);
      }
    })
);

const pages = [
  {
    documentHtml: homeDocumentHtml,
    routePath: "/",
    text: homeMarkdownTemplate,
  },
  {
    documentHtml: glossaryIndexDocumentHtml,
    routePath: "/glossary",
    text: glossaryIndexMarkdown,
  },
  {
    documentHtml: skillIndexDocumentHtml,
    routePath: "/skills",
    text: skillIndexMarkdown,
  },
  {
    documentHtml: loreIndexDocumentHtml,
    routePath: "/lore",
    text: loreIndexMarkdown,
  },
  {
    documentHtml: systemsIndexDocumentHtml,
    routePath: "/systems",
    text: systemsIndexMarkdown,
  },
  {
    documentHtml: tokenmaxxDocumentHtml,
    routePath: "/tokenmaxx",
    text: tokenmaxxMarkdown,
  },
  ...lawSources,
  ...skillSources,
  ...loreSources,
];

const corpusSectionBreak = "\n---\n";

const corpusHead = (corpus: string) => {
  const end = corpus.indexOf(corpusSectionBreak);

  return end === -1 ? corpus : corpus.slice(0, end);
};

const pointerMentions = (text: string) => text.split("For agents:").length - 1;

const llmsFull = llmsFullText("https://ratstack.sh");

const markdownPages = [
  ...pages,
  { routePath: "/auth.md", text: authMarkdown },
  { routePath: "/llms-full.txt", text: corpusHead(llmsFull) },
  { routePath: "/llms.txt", text: llmsText("https://ratstack.sh") },
];

it.effect(
  "/llms-full.txt mentions the agent pointer only in its head, before the first page section",
  () =>
    Effect.sync(() => {
      expect(pointerMentions(llmsFull)).toBe(1);
      expect(pointerMentions(corpusHead(llmsFull))).toBe(1);
    })
);

it.effect.each(markdownPages)(
  "$routePath has exactly one registry pointer under its H1",
  (page) =>
    Effect.sync(() => {
      expect(() => {
        assertAgentPointerLayout(page.text, page.routePath);
      }, page.routePath).not.toThrow();
    })
);

it.effect("agent page rendering refuses missing and duplicate pointers", () =>
  Effect.sync(() => {
    const rendered = renderAgentPage(
      "# Source\n\nSource facts.",
      "/lore/source",
      "Source"
    );

    const pointer =
      "> For agents: start with the [agent guide](https://ratstack.sh/llms.txt). Every page is Markdown by default; add `Accept: text/html` for HTML.\n";

    expect(rendered).toContain(pointer);
    expect(() => {
      assertAgentPointerLayout(rendered.replace(pointer, ""), "/lore/source");
    }).toThrow(ContentBuildError);
    expect(() => {
      assertAgentPointerLayout(`${rendered}\n${pointer}`, "/lore/source");
    }).toThrow(ContentBuildError);
  })
);

it.effect(
  "HTML pointers are hidden registry components, never visible prose",
  () =>
    Effect.sync(() => {
      for (const page of pages) {
        const tokens = htmlTokens(page.documentHtml);

        const pointer = tokens.find(
          (node) =>
            node.kind === "open" &&
            (node.attributes.class?.split(" ").includes("agent-pointer") ??
              false)
        );

        if (page.routePath === "/tokenmaxx") {
          expect(pointer).toBeUndefined();
          expect(page.documentHtml).not.toContain("For agents:");
          continue;
        }

        expect(pointer?.attributes["aria-hidden"], page.routePath).toBe("true");
        expect(pointer?.attributes.class).toContain("visually-hidden");
        expect(pointer?.attributes.hidden).toBeUndefined();

        const main = tokens.findIndex(
          (node) => node.kind === "open" && node.name === "main"
        );

        expect(tokens[main + 1]).toBe(pointer);
        expect(page.documentHtml).toContain("<body><!-- For agents:");

        const closing = tokens.find(
          (node) =>
            node.kind === "close" &&
            node.name === "p" &&
            pointer !== undefined &&
            node.start > pointer.end
        );

        const visible = stripHtmlComments(
          page.documentHtml.slice(0, pointer?.start) +
            page.documentHtml.slice(closing?.end)
        );

        expect(visible).not.toContain("For agents:");
      }
    })
);

it.effect(
  "leading YAML fences are explicit and retain absolute source offsets",
  () =>
    Effect.sync(() => {
      for (const source of [
        "# No metadata\n\n---\n\nBody.",
        "---\n---\n# Empty",
        "---\r\nname: Test\r\n---\r\n# CRLF",
      ]) {
        const root = parseContentMarkdown(source);
        const heading = root.children.find((node) => node.type === "heading");
        expect(
          source.slice(
            heading?.position?.start.offset,
            heading?.position?.end.offset
          )
        ).toContain("# ");
      }

      expect(frontmatterData("---\n---\n# Empty", "empty.md")).toEqual({});
      expect(
        frontmatterData("---\r\nname: Test\r\n---\r\n# CRLF", "crlf.md")
      ).toEqual({
        name: "Test",
      });
      expect(
        frontmatterData("# Body\n\n---\nname: Not metadata", "body.md")
      ).toEqual({});
      expect(
        frontmatterData(
          "---\nnote: |\n  ---\n  body\n---\n# Heading",
          "block.md"
        ).note
      ).toBe("---\nbody\n");
      expect(() =>
        parseContentMarkdown("---\nname: Missing end", "broken.svx")
      ).toThrow(ContentBuildError);
    })
);

it.effect.prop(
  "diagram payloads and labels survive both targets",
  { payload: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9]+$/u)) },
  ({ payload }) =>
    Effect.sync(() => {
      const source = `# Source\n\n<Diagram alt="A factual map">\n\n\`\`\`text\n${payload}\n\`\`\`\n\n</Diagram>`;

      for (const target of ["agent", "human"] as const) {
        const rendered = renderSvxMarkdown(source, target);
        const code: string[] = [];
        visitContentNodes(parseContentMarkdown(rendered), (node) => {
          if (node.type === "code") {
            code.push(node.value);
          }
        });
        expect(code).toEqual([
          payload.replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
        ]);
        expect(rendered).toContain("A factual map");
      }
    })
);

it.effect(
  "components nest structurally and literal code never becomes a component",
  () =>
    Effect.sync(() => {
      const source =
        "# Source\n\n<AgentOnly>\n\nOuter.\n\n<HumanOnly>\nNot for agents.\n</HumanOnly>\n\n<AgentOnly>Inner.</AgentOnly>\n\n</AgentOnly>\n\n`<Missing />`\n\n```svx\n<Missing />\n```\n";

      const rendered = renderSvxMarkdown(source, "agent");
      expect(rendered).toContain("Outer.");
      expect(rendered).toContain("Inner.");
      expect(rendered).not.toContain("Not for agents.");
      expect(rendered).toContain("<Missing />");

      for (const broken of [
        "<Missing />",
        "<AgentOnly>Unclosed",
        "<Diagram alt={expression} />",
      ]) {
        expect(() => renderSvxMarkdown(broken, "agent")).toThrow(
          ContentBuildError
        );
      }

      expect(() =>
        createComponentRegistry({
          // @ts-expect-error -- A malformed external registration must fail the build even when it bypasses the TypeScript contract.
          Broken: { human: () => [] },
        })
      ).toThrow(ContentBuildError);
    })
);

it.effect(
  "link discovery follows Markdown nodes, definitions, and HTML attributes, not code",
  () =>
    Effect.sync(() => {
      const source =
        '[local][target]\n\n[target]: /lore/target\n\n<a href="/lore/html">HTML</a>\n\n`[not a link](/missing)`\n\n```md\n[also not a link](/missing)\n```\n';

      expect(contentLinkHrefs(source).toSorted()).toEqual([
        "/lore/html",
        "/lore/target",
      ]);
    })
);

class RegistryFixtures extends Context.Service<
  RegistryFixtures,
  {
    readonly snippets: ReadonlyMap<string, CodeSnippet>;
    readonly registry: ComponentRegistry;
    readonly extension: ComponentRegistry;
  }
>()("@rat-stack/site/test/component-registry.test/RegistryFixtures") {
  static readonly layer = Layer.effect(
    RegistryFixtures,
    Effect.gen(function* makeRegistryFixtures() {
      const fileSystem = yield* FileSystem.FileSystem;

      const read = (path: string) =>
        fileSystem.readFileString(
          new URL(`../../../${path}`, import.meta.url).pathname
        );

      const peers = yield* Schema.decodeEffect(Schema.fromJsonString(PeerRows))(
        yield* read(".brain/data/peers.json")
      );

      const peersRegistry = peerComponentRegistry(
        peers,
        peerPins(
          yield* read("package.json"),
          yield* read("apps/infra/package.json"),
          yield* read("packages/core/package.json")
        )
      );

      const root = new URL("../../../", import.meta.url).pathname;

      const snapshot = yield* openGitSnapshot(root, false);

      const prepared = yield* prepareCode(yield* collectBuildFences(root)).pipe(
        Effect.provide([Drift.silent, snapshot.sourceLayer])
      );

      const registry = createComponentRegistry({
        ...peersRegistry,
        Code: codeComponent(prepared.snippets),
      });

      const extension = createComponentRegistry({
        ...registry,
        Proof: {
          agent: () => [
            {
              children: [{ type: "text", value: "Registry proof" }],
              type: "paragraph",
            },
          ],
          human: () => [],
        },
      });

      return RegistryFixtures.of({
        extension,
        registry,
        snippets: prepared.snippets,
      });
    })
  ).pipe(
    Layer.provide([
      NodeServices.layer,
      plainLayer([
        "text",
        "markdown",
        "typescript",
        "javascript",
        "bash",
        "css",
        "html",
        "json",
        "sql",
        "svelte",
        "toml",
        "yaml",
      ]),
    ])
  );
}

const registryServices = Layer.provideMerge(
  RegistryFixtures.layer,
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest)
);

it.layer(registryServices)("file-backed registry pages", (test) => {
  test.effect.each([...lawSources, ...skillSources, ...loreSources])(
    "$routePath uses the shared svx registry",
    (page) =>
      Effect.gen(function* checkFileBackedSourceRegistry() {
        const fileSystem = yield* FileSystem.FileSystem;
        const fixtures = yield* RegistryFixtures;

        const file = new URL(`../../../${page.sourcePath}`, import.meta.url)
          .pathname;

        if (!(yield* fileSystem.exists(file))) {
          return;
        }

        const source = yield* fileSystem.readFileString(file);

        const rendered = renderSvxMarkdown(
          source,
          "agent",
          {},
          fixtures.registry
        );

        expect(rendered.length, page.sourcePath).toBeGreaterThan(0);
        const code: string[] = [];
        visitContentNodes(parseContentMarkdown(rendered), (node) => {
          if (node.type === "code") {
            code.push(node.value);
          }
        });

        for (const node of collectCodeFences(source, page.sourcePath)) {
          const snippet = fixtures.snippets.get(codeIdentity(node));

          if (snippet !== undefined) {
            expect(code, page.sourcePath).toContain(
              snippet.lines.map((line) => line.text).join("\n")
            );
          }
        }

        expect(
          renderSvxMarkdown(
            `${source}\n\n<Proof />`,
            "agent",
            {},
            fixtures.extension
          ),
          page.sourcePath
        ).toContain("Registry proof");
      })
  );
});
