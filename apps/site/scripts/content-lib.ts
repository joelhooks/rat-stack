import {
  checkWikiLink,
  firstUseLinker,
  glossarySlug,
  isBrainSource,
  resolveWikiLink,
} from "@rat-stack/lore/wiki-compiler";
import { Schema } from "effect";
import { DomUtils, ElementType, parseDocument } from "htmlparser2";

import { publishAgentGuide } from "./agent-discovery.ts";
import { bibliographySourceSchema } from "./component-data.ts";
import type { BibliographySource, CopyPromptSpec } from "./component-data.ts";
import {
  componentContext,
  createComponentRegistry,
  renderBrainMarkdown,
  renderComponent,
  renderSvxMarkdown,
} from "./component-registry.ts";
import type { ComponentInput } from "./component-registry.ts";
import { buildError, violation } from "./content-error.ts";
import {
  contentHeadings,
  contentLinkHrefs,
  contentRoot,
  countHtmlElements,
  frontmatterData,
  frontmatterSchemaError,
  htmlTokens,
  parseContentMarkdown,
  scanLeadingFrontmatterFence,
  stringifyContentMarkdown,
  visitContentNodes,
} from "./svx-ast.ts";

const tierLetters = new Set(["S", "A", "B", "C", "D", "E", "F"]);

const pairedTableHeaders = new Set(["Seen / checked", "XState · bridge"]);

const tierOfCell = (header: string, text: string) =>
  header === "Tier" && tierLetters.has(text) ? text : undefined;

export {
  buildError,
  ContentBuildError,
  ContentRuleViolation,
  violation,
} from "./content-error.ts";

export interface ResponsiveTableNode {
  readonly type: string;
  readonly tagName?: string;
  readonly value?: string;
  properties?: Record<
    string,
    boolean | number | string | null | undefined | readonly (string | number)[]
  >;
  children?: ResponsiveTableNode[];
}

const responsiveTableText = (node: ResponsiveTableNode): string =>
  node.value ?? (node.children ?? []).map(responsiveTableText).join("");

const tableChildren = (node: ResponsiveTableNode, tagName: string) =>
  (node.children ?? []).filter((child) => child.tagName === tagName);

const childrenOfTable = (node: ResponsiveTableNode) =>
  (node.children ?? []).filter((child) =>
    ["thead", "tbody", "tfoot"].includes(child.tagName ?? "")
  );

const tableToken = (value: string): ResponsiveTableNode => ({
  children: [{ type: "text", value }],
  properties: { className: ["table-token"] },
  tagName: "span",
  type: "element",
});

const formatTableHeader = (cell: ResponsiveTableNode) => {
  cell.properties = { ...cell.properties, role: "columnheader", scope: "col" };

  if (pairedTableHeaders.has(responsiveTableText(cell).trim())) {
    cell.properties.className = ["table-pair-header"];
  }
};

const formatTableCellTokens = (
  cell: ResponsiveTableNode,
  header: string,
  text: string
) => {
  const pair = pairedTableHeaders.has(header) ? text.split(" · ") : [];

  if (pair.length === 2) {
    cell.properties = { ...cell.properties, className: ["table-pair"] };
    cell.children = pair.map(tableToken);
  } else if (
    header !== "Studied" &&
    /^(?:[@\w./-]+)(?:\s[=≠])?[⁰¹²³⁴⁵⁶⁷⁸⁹]*$/u.test(text)
  ) {
    cell.properties = { ...cell.properties, className: ["table-token"] };
  }

  if (header === "Repo") {
    for (const link of tableChildren(cell, "a")) {
      const [owner, repo, ...rest] = responsiveTableText(link).split("/");

      if (
        owner !== undefined &&
        owner !== "" &&
        repo !== undefined &&
        repo !== "" &&
        rest.length === 0
      ) {
        link.children = [
          tableToken(`${owner}/`),
          { children: [], properties: {}, tagName: "wbr", type: "element" },
          tableToken(repo),
        ];
      }
    }
  }
};

export const responsiveTables = () => {
  let heading = "";

  const visit = (node: ResponsiveTableNode): void => {
    if (node.tagName !== undefined && /^h[1-6]$/u.test(node.tagName)) {
      heading = responsiveTableText(node).trim();
    }

    const children = node.children ?? [];

    for (const [index, child] of children.entries()) {
      if (child.tagName !== "table") {
        visit(child);
        continue;
      }

      const headers = tableChildren(child, "thead")
        .flatMap((section) => tableChildren(section, "tr"))
        .flatMap((row) => tableChildren(row, "th"))
        .map(responsiveTableText);

      const caption = tableChildren(child, "caption")
        .map(responsiveTableText)
        .join("")
        .trim();

      const label = caption || heading || headers.join(" / ") || "Data";
      child.properties = { ...child.properties, role: "table" };

      for (const section of childrenOfTable(child)) {
        section.properties = { ...section.properties, role: "rowgroup" };

        for (const row of tableChildren(section, "tr")) {
          row.properties = { ...row.properties, role: "row" };

          for (const cell of tableChildren(row, "th")) {
            formatTableHeader(cell);
          }

          for (const [column, cell] of tableChildren(row, "td").entries()) {
            const header = headers[column]?.trim() ?? "";
            const text = responsiveTableText(cell).trim();
            const tier = tierOfCell(header, text);

            cell.properties = {
              ...cell.properties,
              dataLabel: header === "" ? `Column ${column + 1}` : header,
              role: "cell",
            };

            formatTableCellTokens(cell, header, text);

            if (tier !== undefined) {
              cell.properties.dataTier = tier;
            }
          }
        }
      }

      children[index] = {
        children: [child],
        properties: {
          ariaLabel: `${label} table`,
          className:
            headers.length >= 6
              ? ["table-wrapper", "table-wide"]
              : ["table-wrapper"],
          role: "region",
          tabIndex: 0,
        },
        tagName: "div",
        type: "element",
      };
    }
  };

  return visit;
};

export type LoreGroup = "idea" | "concept" | "source" | "person" | "system";

export const SYSTEMS_DIRECTORY = ".brain/areas";

export const sectionOf = (group: LoreGroup) =>
  group === "system"
    ? ({ href: "/systems", kind: "System", label: "systems" } as const)
    : ({ href: "/lore", kind: "Lore", label: "lore" } as const);

export const SYSTEM_SECTIONS = [
  "What it does",
  "The standard",
  "How to check",
] as const;

export interface LoreTermTarget {
  readonly routePath: string;
  readonly term: string;
}

export type { BibliographySource } from "./component-data.ts";

export interface LorePageMetadata {
  readonly bibliography: readonly BibliographySource[];
  readonly card?: string;
  readonly prerequisites: readonly string[];
  readonly date?: string;
  readonly description: string;
  readonly diagram?: string;
  readonly learn?: boolean;
  readonly plain?: string;
  readonly group: LoreGroup;
  readonly routePath: `/lore/${string}` | `/systems/${string}`;
  readonly slug: string;
  readonly sourcePath: string;
  readonly sources: readonly string[];
  readonly speaker?: string;
  readonly terms: readonly string[];
  readonly title: string;
  readonly url?: string;
}

export const loreFrontmatterSchema = Schema.Struct({
  card: Schema.optional(Schema.String),
  created_at: Schema.optional(Schema.String),
  date: Schema.optional(Schema.String),
  description: Schema.String,
  diagram: Schema.optional(Schema.String),
  group: Schema.Literals(["idea", "concept", "source", "person", "system"]),
  learn: Schema.optional(Schema.Boolean),
  plain: Schema.optional(Schema.String),
  prerequisites: Schema.optional(Schema.Array(Schema.String)),
  sources: Schema.Array(
    Schema.Union([Schema.String, bibliographySourceSchema])
  ),
  speaker: Schema.optional(Schema.String),
  terms: Schema.optional(Schema.Array(Schema.String)),
  title: Schema.String,
  updated: Schema.optional(Schema.String),
  updated_at: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
});

export const frontmatterTerms = (rawText: string, sourcePath: string) =>
  Schema.decodeUnknownSync(Schema.Array(Schema.String))(
    frontmatterData(rawText, sourcePath).terms ?? []
  );

export const frontmatterValue = (
  rawText: string,
  sourcePath: string,
  field: string
) => {
  try {
    return Schema.decodeUnknownSync(Schema.String)(
      frontmatterData(rawText, sourcePath)[field]
    );
  } catch (error) {
    throw Schema.isSchemaError(error)
      ? frontmatterSchemaError(rawText, sourcePath, error, field)
      : error;
  }
};

type LoreFrontmatter = typeof loreFrontmatterSchema.Type;

type MutableLorePageMetadata = {
  -readonly [Key in keyof LorePageMetadata]: LorePageMetadata[Key];
};

const decodeLoreFrontmatter = (
  sourcePath: string,
  rawText: string
): LoreFrontmatter => {
  const data = frontmatterData(rawText, sourcePath);

  try {
    return Schema.decodeUnknownSync(loreFrontmatterSchema, {
      onExcessProperty: "error",
    })(data);
  } catch (error) {
    throw Schema.isSchemaError(error)
      ? frontmatterSchemaError(
          rawText,
          sourcePath,
          error,
          undefined,
          "repair the YAML against `loreFrontmatterSchema` in `apps/site/scripts/content-lib.ts`; a linked source needs `url`, `title`, `publisher`, `note`, and `accessed`, and a recorded source needs `kind: recording`, `title`, `recordedAt` (YYYY-MM-DD), and `note`, with no `url`."
        )
      : error;
  }
};

const validateLoreDescription = (
  sourcePath: string,
  decoded: LoreFrontmatter
) => {
  if (decoded.title.trim() === "" || decoded.description.trim() === "") {
    throw buildError(
      "frontmatter",
      sourcePath,
      violation(
        "title and description must not be empty.",
        "Search results, page cards, and llms.txt show both.",
        "fill in `title:` and `description:` in the frontmatter."
      )
    );
  }

  if (decoded.description.match(/[.!?](?=\s|$)/gu)?.length !== 1) {
    throw buildError(
      "frontmatter",
      sourcePath,
      violation(
        "description must be one sentence ending in punctuation.",
        "The description is the page's card and meta description, which read as one claim.",
        "rewrite `description:` as one sentence ending in `.`, `!`, or `?`, and move the rest into the page body."
      )
    );
  }
};

const validateSystemPlacement = (
  sourcePath: string,
  decoded: LoreFrontmatter,
  rawText: string
) => {
  const inSystems = sourcePath.startsWith(`${SYSTEMS_DIRECTORY}/`);

  if (inSystems !== (decoded.group === "system")) {
    throw buildError(
      "frontmatter",
      sourcePath,
      violation(
        `system pages live in ${SYSTEMS_DIRECTORY} with group: system, and nothing else does.`,
        "The site publishes /systems/ pages from that directory and that group together.",
        `move the file into \`${SYSTEMS_DIRECTORY}/\` and set \`group: system\`, or move it out and choose another \`group:\`.`
      )
    );
  }

  if (!inSystems) {
    return;
  }

  const headings = new Set(contentHeadings(rawText, 2, sourcePath));

  const missing = SYSTEM_SECTIONS.filter((section) => !headings.has(section));

  if (missing.length > 0) {
    throw buildError(
      "frontmatter",
      sourcePath,
      violation(
        `system pages need sections: ${missing.join(", ")}.`,
        "Every system page says what it does, the standard it keeps, and how to check it.",
        `add the missing H2 headings: ${missing.map((section) => `\`## ${section}\``).join(", ")}.`
      )
    );
  }
};

const validateLoreGroup = (sourcePath: string, decoded: LoreFrontmatter) => {
  if (decoded.group !== "source") {
    return;
  }

  if (
    decoded.speaker?.trim() === undefined ||
    decoded.speaker.trim() === "" ||
    decoded.date === undefined ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(decoded.date) ||
    decoded.url === undefined
  ) {
    throw buildError(
      "frontmatter",
      sourcePath,
      violation(
        "source pages require speaker, date, and recording url.",
        "A source page cites a recording, and readers need to find it.",
        "set `speaker:`, `date:` as YYYY-MM-DD, and `url:` to the recording in the frontmatter."
      )
    );
  }
};

const validateLoreTerms = (sourcePath: string, decoded: LoreFrontmatter) => {
  const terms = decoded.terms ?? [];

  if (decoded.group !== "source" && terms.length === 0) {
    throw buildError(
      "frontmatter",
      sourcePath,
      violation(
        `${decoded.group} pages must declare terms.`,
        "Terms feed the glossary, first-use links, and search.",
        "add `terms:` with at least one term the page teaches."
      )
    );
  }

  if (terms.some((term) => term.trim() === "")) {
    throw buildError(
      "frontmatter",
      sourcePath,
      violation(
        "terms must not contain an empty value.",
        "An empty term links nothing and breaks the term index.",
        "delete the empty entry from `terms:`."
      )
    );
  }

  return terms;
};

const validateLoreSources = (sourcePath: string, decoded: LoreFrontmatter) => {
  for (const source of [
    ...decoded.sources.flatMap((entry) => {
      if (Schema.is(Schema.String)(entry)) {
        return [entry];
      }

      return entry.kind === "recording" ? [] : [entry.url];
    }),
    ...(decoded.url === undefined ? [] : [decoded.url]),
  ]) {
    let parsed: URL;

    try {
      parsed = new URL(source);
    } catch (error) {
      throw buildError("frontmatter", sourcePath, error);
    }

    if (parsed.protocol !== "https:") {
      throw buildError(
        "frontmatter",
        sourcePath,
        violation(
          `source must be a public HTTPS URL: ${source}.`,
          "Readers follow these links, and a private or plain-HTTP link fails them.",
          "replace it with the public `https://` URL, or cite it as `kind: recording`."
        )
      );
    }
  }
};

export const parseLorePage = (
  sourcePath: string,
  rawText: string
): LorePageMetadata => {
  const filename = sourcePath.split("/").at(-1) ?? "";

  const slug = isBrainSource(filename)
    ? filename.slice(0, filename.lastIndexOf("."))
    : "";

  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug)) {
    throw buildError(
      "frontmatter",
      sourcePath,
      violation(
        "lore filename must be a lowercase kebab-case .mdfx or .svx slug.",
        "The filename becomes the page's URL.",
        "rename the file, for example `My Page.svx` to `my-page.svx`."
      )
    );
  }

  if (scanLeadingFrontmatterFence(rawText, sourcePath).yaml === undefined) {
    throw buildError(
      "frontmatter",
      sourcePath,
      violation(
        "missing YAML frontmatter.",
        "Every page declares its title, description, group, and terms there.",
        "start the file with a `---` fenced YAML block that declares `title:`, `description:`, `group:`, and `terms:`."
      )
    );
  }

  const decoded = decodeLoreFrontmatter(sourcePath, rawText);
  validateLoreDescription(sourcePath, decoded);

  const terms = validateLoreTerms(sourcePath, decoded);

  validateLoreGroup(sourcePath, decoded);
  validateSystemPlacement(sourcePath, decoded, rawText);
  validateLoreSources(sourcePath, decoded);

  const bibliography = decoded.sources.map((source) => {
    if (!Schema.is(Schema.String)(source) && source.kind === "recording") {
      if (
        [source.title, source.note].some(
          (value) => value.trim() === "" || /[\r\n]/u.test(value)
        ) ||
        /https?:\/\//u.test(source.title)
      ) {
        throw buildError(
          "bibliography",
          sourcePath,
          violation(
            "recording sources require a plain title, note, and ISO recordedAt date.",
            "The bibliography renders a recording as plain text, without a link.",
            "give the source a one-line `title:` and `note:` with no URL, and `recordedAt:` as YYYY-MM-DD."
          )
        );
      }

      return source;
    }

    if (
      Schema.is(Schema.String)(source) ||
      [source.title, source.note, source.publisher].some(
        (value) => value.trim() === "" || /[\r\n]/u.test(value)
      ) ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(source.accessed) ||
      /https?:\/\//u.test(source.title)
    ) {
      throw buildError(
        "bibliography",
        sourcePath,
        violation(
          "every source requires title, publisher, note, and accessed date.",
          "The bibliography tells readers who published each source and when it was read.",
          "replace a bare URL string with `{ url, title, publisher, note, accessed: YYYY-MM-DD }`, each value on one line."
        )
      );
    }

    return source;
  });

  const metadata: MutableLorePageMetadata = {
    bibliography,
    card: decoded.card ?? decoded.description,
    description: decoded.description,
    group: decoded.group,
    prerequisites: decoded.prerequisites ?? [],
    routePath:
      decoded.group === "system" ? `/systems/${slug}` : `/lore/${slug}`,
    slug,
    sourcePath,
    sources: bibliography.flatMap((source) =>
      source.kind === "linked" ? [source.url] : []
    ),
    terms,
    title: decoded.title,
  };

  if (decoded.date !== undefined) {
    metadata.date = decoded.date;
  }

  if (decoded.speaker !== undefined) {
    metadata.speaker = decoded.speaker;
  }

  if (decoded.plain !== undefined) {
    metadata.plain = decoded.plain;
  }

  if (decoded.diagram !== undefined) {
    metadata.diagram = decoded.diagram;
  }

  if (decoded.learn !== undefined) {
    metadata.learn = decoded.learn;
  }

  if (decoded.url !== undefined) {
    metadata.url = decoded.url;
  }

  return metadata;
};

export const assertLoreTerms = (
  pages: readonly Pick<LorePageMetadata, "sourcePath" | "terms">[]
): void => {
  const owners = new Map<string, string>();

  for (const page of pages) {
    for (const term of page.terms) {
      const normalized = term.trim().toLowerCase();
      const previousPath = owners.get(normalized);

      if (previousPath !== undefined) {
        throw buildError(
          "lore terms",
          `${page.sourcePath} (previous claimant: ${previousPath})`,
          violation(
            `term "${term}" is claimed by multiple pages.`,
            "Each term links to exactly one teaching page.",
            "keep the term in one page's `terms:` and link to that page from the other."
          )
        );
      }

      owners.set(normalized, page.sourcePath);
    }
  }
};

export interface GlossaryEntry {
  readonly term: string;
  readonly summary: string;
  readonly routePath: string;
}

interface GlossaryPage {
  readonly description: string;
  readonly routePath: string;
}

const glossaryDefinitions: readonly GlossaryEntry[] = [
  {
    routePath: "/lore/at-protocol",
    summary:
      "The Authenticated Transfer Protocol, a decentralized protocol for social web applications with persistent account identities and signed public data repositories.",
    term: "AT Protocol",
  },
  {
    routePath: "/lore/at-protocol",
    summary:
      "A DID (decentralized identifier) gives an AT Protocol account a persistent identity linked to keys and a hosting provider.",
    term: "decentralized identifier",
  },
  {
    routePath: "/lore/at-protocol",
    summary:
      "A Personal Data Server that hosts account data and serves as the authoritative host for the account's repository.",
    term: "PDS",
  },
  {
    routePath: "/lore/at-protocol",
    summary:
      "An AT Protocol schema definition for records, HTTP endpoints, or event stream messages, identified by a namespaced identifier.",
    term: "lexicon",
  },
  {
    routePath: "/lore/shitrat",
    summary:
      "Joel Hooks' terminal-dwelling AI familiar, with a public site and incident log at shitrat.ai.",
    term: "ShitRat",
  },
  {
    routePath: "/lore/shitratgit-bot",
    summary:
      "The bot author identity used for ShitRat's commits in rat-stack's Git history.",
    term: "shitratgit[bot]",
  },
  {
    routePath: "/lore/code-snippets",
    summary:
      "A published TypeScript code block that the content build writes out and pnpm check typechecks, with explicit reasons required for authored examples that opt out.",
    term: "doc-fence",
  },
  {
    routePath: "/lore/shitrat-bestiary",
    summary:
      "Stored Git query results and source fingerprints that the content build checks for drift before rendering pages.",
    term: "Git snapshot",
  },
  {
    routePath: "/lore/rat-king",
    summary:
      "An agent-mail system with named mailboxes, signed messages, optional encryption, and Pi, CLI, and MCP clients.",
    term: "Rat King",
  },
  {
    routePath: "/lore/effect-basics",
    summary:
      "A TypeScript library for describing work with typed failures and required services. A runtime executes the description.",
    term: "Effect",
  },
  {
    routePath: "/lore/effect-basics",
    summary:
      "A service that a description of work still needs before it can run.",
    term: "requirement",
  },
  {
    routePath: "/lore/effect-basics",
    summary:
      "An unexpected execution failure, separate from the failures that callers are expected to handle.",
    term: "defect",
  },
  {
    routePath: "/lore/schemas-define-the-boundary",
    summary:
      "A description of accepted values, their TypeScript types, and the rules for checking and converting them at runtime.",
    term: "Schema",
  },
  {
    routePath: "/lore/services-capture-dependencies",
    summary:
      "A named interface for one job. Callers request it by its identifier, and startup code supplies its implementation.",
    term: "service",
  },
  {
    routePath: "/lore/services-capture-dependencies",
    summary:
      "The identifier used to request a service, a named interface for one job, from Effect's collection of available implementations.",
    term: "service tag",
  },
  {
    routePath: "/lore/layers-make-dependencies-explicit",
    summary:
      "A description of how to build service implementations and supply what their construction needs.",
    term: "Layer",
  },
  {
    routePath: "/lore/layers-make-dependencies-explicit",
    summary:
      "Sharing a constructed service within one build context by the identity of the Layer that builds it.",
    term: "Layer memoization",
  },
  {
    routePath: "/lore/layers-make-dependencies-explicit",
    summary:
      "Reusing a previously constructed result within a stated context. Service construction shares results by Layer identity within one build context.",
    term: "memoization",
  },
  {
    routePath: "/systems/capabilities",
    summary:
      "The shared name, input, output, failure, and metadata for an action. It contains no server-side implementation.",
    term: "contract",
  },
  {
    routePath: "/systems/capabilities",
    summary:
      "One named action with a contract describing its accepted values and a server-side implementation that performs the work.",
    term: "capability",
  },
  {
    routePath: "/systems/capabilities",
    summary:
      "The server-side implementation called after input validation and any required approval.",
    term: "handler",
  },
  {
    routePath: "/lore/one-capability-every-surface",
    summary:
      "Code that turns a named action and its shared definition into a command, HTTP API, MCP tool, RPC interface, or code-mode interface.",
    term: "projection",
  },
  {
    routePath: "/lore/one-capability-every-surface",
    summary:
      "Code that exposes a named action through a particular interface without adding separate business behavior.",
    term: "capability projection",
  },
  {
    routePath: "/lore/one-schema-three-surfaces",
    summary:
      "A way to call a named action, such as the command line or HTTP API.",
    term: "interface",
  },
  {
    routePath: "/lore/one-schema-three-surfaces",
    summary:
      "In the motto “one capability, every surface”, a way to call a named action. Other prose uses “interface”.",
    term: "surface",
  },
  {
    routePath: "/lore/cartridges",
    summary:
      "A package for one job that includes its implementation and needed infrastructure. It must pass the project's add-and-remove test.",
    term: "cartridge",
  },
  {
    routePath: "/lore/cartridges",
    summary:
      "Add one package and one provision line, then remove them without breaking unrelated packages. The package owns its resources and connections.",
    term: "cartridge test",
  },
  {
    routePath: "/lore/the-fence",
    summary:
      "Compiler checks, lint rules, and hooks that reject prohibited code and shortcuts. They do not prove every runtime behavior.",
    term: "fence",
  },
  {
    routePath: "/skills/learn-alchemy",
    summary:
      "An infrastructure tool built with Effect. Its program declares cloud resources and can produce a plan before applying changes.",
    term: "Alchemy",
  },
  {
    routePath: "/skills/learn-alchemy",
    summary:
      "One program that declares infrastructure and returns its outputs.",
    term: "Alchemy Stack",
  },
  {
    routePath: "/lore/alchemy-domain",
    summary:
      "Alchemy's domain-driven design framework for Effect: commands, aggregates and events, tested in memory and hosted on Cloudflare Durable Objects.",
    term: "Alchemy Domain",
  },
  {
    routePath: "/lore/bindings",
    summary:
      "A declared connection that gives a Cloudflare Worker a typed runtime value or access to a resource.",
    term: "binding",
  },
  {
    routePath: "/lore/mcp-is-another-surface",
    summary:
      "Model Context Protocol: a protocol through which an agent client discovers and calls tools.",
    term: "MCP",
  },
  {
    routePath: "/skills/learn-rat-stack",
    summary:
      "Remote procedure call: a client calls a named operation implemented on the server.",
    term: "RPC",
  },
  {
    routePath: "/lore/one-program-can-replace-several-tool-calls",
    summary:
      "Running one program that combines calls to declared actions inside a restricted environment.",
    term: "code mode",
  },
  {
    routePath: "/systems/agent-front-door",
    summary: publishAgentGuide
      ? "Agent2Agent protocol. This site's implementation answers documentation questions through search and read."
      : "Agent2Agent protocol.",
    term: "A2A",
  },
  {
    routePath: "/systems/agent-front-door",
    summary: publishAgentGuide
      ? "The discovery documents and callable HTTP, MCP, A2A, and code-mode endpoints hosted by this site."
      : "Discovery documents and endpoints that let agents call tools.",
    term: "agent interfaces",
  },
  {
    routePath: "/lore/hexagonal-architecture",
    summary:
      "An application-owned interface named for the job the application needs.",
    term: "port",
  },
  {
    routePath: "/lore/hexagonal-architecture",
    summary:
      "An implementation that connects an application-owned interface to a particular external technology or provider.",
    term: "adapter",
  },
  {
    routePath: "/lore/structure-effect-by-domain",
    summary:
      "Startup code that chooses and supplies the application's service implementations.",
    term: "composition root",
  },
  {
    routePath: "/lore/context-and-requirements",
    summary: "The collection of services supplied to running work in Effect.",
    term: "context",
  },
  {
    routePath: "/lore/error-model",
    summary:
      "A declared failure carried in an Effect description's E type parameter. Callers can handle it.",
    term: "expected failure",
  },
  {
    routePath: "/lore/lifecycles-are-machines",
    summary:
      "A running unit that processes events or performs work for a state machine. Declared Effect actors perform this repo's side effects.",
    term: "actor",
  },
  {
    routePath: "/lore/lifecycles-are-machines",
    summary: "Named states and the events that permit movement between them.",
    term: "state machine",
  },
  {
    routePath: "/lore/lifecycles-are-machines",
    summary:
      "A definition of named states and the events that permit movement between them.",
    term: "machine",
  },
  {
    routePath: "/lore/implicit-state-machines",
    summary:
      "State-transition logic spread across flags, conditions and loops instead of written as named states and events, so nobody can list which moves are allowed.",
    term: "implicit state machine",
  },
  {
    routePath: "/lore/concurrent-work-needs-an-owner",
    summary:
      "Independently running work in Effect. Its fork operation determines its lifetime and ownership.",
    term: "fiber",
  },
  {
    routePath: "/lore/concurrent-work-needs-an-owner",
    summary:
      "Independently running work owned by a cleanup scope. Closing that scope interrupts the work.",
    term: "scoped fiber",
  },
  {
    routePath: "/lore/concurrent-work-needs-an-owner",
    summary:
      "The number of collection items whose work can run at the same time.",
    term: "traversal concurrency",
  },
  {
    routePath: "/lore/concurrent-work-needs-an-owner",
    summary:
      "A consumer's demand limits how quickly its producer can progress. An unbounded queue can break that constraint.",
    term: "backpressure",
  },
  {
    routePath: "/lore/concurrent-work-needs-an-owner",
    summary:
      "A stream consumer requests data as it can process it, limiting the producer's progress.",
    term: "stream backpressure",
  },
  {
    routePath: "/lore/scopes-own-resources",
    summary:
      "An owner for registered cleanup operations. Closing it runs those operations.",
    term: "Scope",
  },
  {
    routePath: "/lore/scopes-own-resources",
    summary:
      "A cleanup operation registered with an owner or an acquire-use-release operation.",
    term: "resource finalizer",
  },
  {
    routePath: "/lore/configuration-is-a-dependency",
    summary:
      "A description of how to build a service containing validated configuration values.",
    term: "configuration Layer",
  },
  {
    routePath: "/lore/configuration-is-a-dependency",
    summary:
      "The source of raw configuration inputs that Effect reads and validates.",
    term: "ConfigProvider",
  },
  {
    routePath: "/lore/run-effect-at-the-boundary",
    summary:
      "The place where code outside Effect needs to execute a description of work.",
    term: "runtime boundary",
  },
  {
    routePath: "/lore/run-effect-at-the-boundary",
    summary:
      "A runtime that retains constructed services between calls until it is disposed.",
    term: "managed runtime",
  },
  {
    routePath: "/lore/http-responses-need-validation",
    summary:
      "Repeating an operation creates no additional change beyond its first successful application.",
    term: "idempotency",
  },
  {
    routePath: "/lore/trace-meaningful-operations",
    summary:
      "Understanding a running system through logs, metrics, and traces.",
    term: "observability",
  },
  {
    routePath: "/lore/trace-meaningful-operations",
    summary:
      "The logs, measurements, and trace data recorded about a running system.",
    term: "telemetry",
  },
  {
    routePath: "/lore/epistemic-telemetry",
    summary:
      "A record of how a check supports a claim, which cases it covered and what remains unknown.",
    term: "epistemic telemetry",
  },
  {
    routePath: "/lore/trace-meaningful-operations",
    summary: "A record of an operation's timing and outcome.",
    term: "trace span",
  },
  {
    routePath: "/lore/trace-meaningful-operations",
    summary: "A record of an operation's timing and outcome.",
    term: "tracing span",
  },
  {
    routePath: "/lore/trace-meaningful-operations",
    summary:
      "Sending recorded trace data to a collector. Sending, acceptance, and stored retrieval are separate observations.",
    term: "trace export",
  },
  {
    routePath: "/skills/add-a-store",
    summary:
      "The authoritative store for a fact. Derived copies can be rebuilt from it.",
    term: "system of record",
  },
  {
    routePath: "/skills/add-a-store",
    summary:
      "Derived data arranged for efficient reads. It does not become the authority for writes.",
    term: "read model",
  },
  {
    routePath: "/lore/code-snippets",
    summary:
      "A code block delimited by backticks. Its opening line can carry a language and excerpt options.",
    term: "Markdown code fence",
  },
  {
    routePath: "/lore/code-snippets",
    summary:
      "Options on the opening line of a Markdown code block. These options are separate from the project's enforcement checks.",
    term: "fence metadata",
  },
  {
    routePath: "/lore/code-snippets",
    summary:
      "The repository, commit, file, and original lines from which an excerpt comes.",
    term: "provenance",
  },
  {
    routePath: "/lore/build-time-work-stays-out-of-requests",
    summary: "Generated output identified by a hash of its content.",
    term: "content-addressed output",
  },
  {
    routePath: "/skills/gardener",
    summary: "An exact dependency version or source revision.",
    term: "pin",
  },
  {
    routePath: "/lore/pinned-sources-can-report-drift",
    summary:
      "A difference between selected pinned lines and the current source. It does not replace the pinned text.",
    term: "source drift",
  },
  {
    routePath: "/lore/engine-neutral-tokens-keep-adapters-replaceable",
    summary:
      "A segment of source text with a syntax role and font style, independent of Shiki's types.",
    term: "engine-neutral token",
  },
  {
    routePath: "/lore/engine-neutral-tokens-keep-adapters-replaceable",
    summary:
      "An interface for turning source code into per-line syntax tokens.",
    term: "highlighter port",
  },
  {
    routePath: "/lore/accumulate-independent-errors",
    summary:
      "Collecting independent failures so one result reports all of them before generated files are written.",
    term: "error accumulation",
  },
  {
    routePath: "/lore/there-is-no-isr-on-cloudflare",
    summary:
      "Incremental static regeneration: rebuilding a cached page after its revalidation interval while serving a previously generated page.",
    term: "ISR",
  },
  {
    routePath: "/lore/there-is-no-isr-on-cloudflare",
    summary:
      "Cloudflare's programmable cache for HTTP responses. Each location holds its own cached responses.",
    term: "Workers Cache",
  },
  {
    routePath: "/lore/tests-that-earn-their-place",
    summary:
      "Tests whose expected answers repeat the implementation instead of stating an independent rule.",
    term: "tautological tests",
  },
  {
    routePath: "/lore/no-comments",
    summary:
      "Prose comments are banned. Explained tool directives, safety assertions, and type-only JavaScript JSDoc have stated exceptions.",
    term: "no comments",
  },
  {
    routePath: "/skills/uncomplect",
    summary: "Separate concerns that currently change together.",
    term: "uncomplect",
  },
  {
    routePath: "/skills/uncomplect",
    summary:
      "A thin browser route and view that reads client state and calls named client commands.",
    term: "feature",
  },
  {
    routePath: "/skills/uncomplect",
    summary:
      "Browser code that owns queries, named commands, and the local copy of server state.",
    term: "client",
  },
  {
    routePath: "/lore/circuit-breakers-have-state",
    summary:
      "A guard that fails calls to an unhealthy dependency at once, then lets a probe test recovery.",
    term: "circuit breaker",
  },
  {
    routePath: "/lore/bulkheads-isolate-capacity",
    summary:
      "A reserved share of capacity that one workload cannot take from another.",
    term: "bulkhead",
  },
  {
    routePath: "/lore/dead-letters-need-a-return-path",
    summary:
      "A durable holding place for work that exhausted its retries, with an owner who repairs and redrives it.",
    term: "dead-letter queue",
  },
  {
    routePath: "/lore/admission-controls-new-work",
    summary:
      "A decision at the entry point to accept, defer, or refuse new work under current load.",
    term: "admission control",
  },
  {
    routePath: "/lore/retry-load-needs-a-budget",
    summary:
      "A limit on the total retry attempts that one owner allows across a call path.",
    term: "retry budget",
  },
  {
    routePath: "/lore/queues-pipelines-workflows-and-k2-do-different-jobs",
    summary:
      "A Cloudflare message queue. A consumer Worker acknowledges or retries each message, and delivery is at least once.",
    term: "Cloudflare Queues",
  },
  {
    routePath: "/lore/queues-pipelines-workflows-and-k2-do-different-jobs",
    summary:
      "Cloudflare's streaming ingestion product, named Cloudflare.Pipelines in Alchemy. A stream receives events, SQL transforms them, and a sink writes them to R2.",
    term: "Basin Pipelines",
  },
  {
    routePath: "/lore/queues-pipelines-workflows-and-k2-do-different-jobs",
    summary:
      "Cloudflare's durable multi-step execution. Each step retries on its own, and a run can sleep or wait for an external event.",
    term: "Cloudflare Workflows",
  },
  {
    routePath: "/lore/queues-pipelines-workflows-and-k2-do-different-jobs",
    summary:
      "Cloudflare's durable event log. Every subscription reads every record, and records stay until retention ends.",
    term: "K2",
  },
  {
    routePath: "/lore/workers-answer-requests-durable-objects-own-named-state",
    summary:
      "Cloudflare's request handler. One isolate may serve many requests and can be evicted, so code must not rely on module state.",
    term: "Worker",
  },
  {
    routePath: "/lore/workers-answer-requests-durable-objects-own-named-state",
    summary:
      "A Cloudflare Worker with a globally unique name and private, strongly consistent storage. Requests reach it by name.",
    term: "Durable Object",
  },
  {
    routePath: "/lore/request-lifetime-is-not-durability",
    summary:
      "A Worker call that keeps work running after the response, within a shared post-response time allowance.",
    term: "waitUntil",
  },
  {
    routePath: "/lore/a-browser-send-follows-one-path",
    summary:
      "The browser UI framework in rat-stack. A program keeps a Model, handles Messages in update, and runs side effects as named Commands.",
    term: "Foldkit",
  },
  {
    routePath: "/systems/web",
    summary:
      "The frontend library built on Effect and the Elm Architecture that continues Foldkit 0.x. It will be the frontend of the future full-stack Foldkit.",
    term: "Effect UI",
  },
];

export const glossaryEntries = (
  pages: readonly GlossaryPage[],
  definitions: readonly GlossaryEntry[] = glossaryDefinitions
): readonly GlossaryEntry[] => {
  const entries = new Map<string, GlossaryEntry>();

  for (const entry of definitions) {
    const key = entry.term.trim().toLowerCase();

    const page = pages.find(
      (candidate) => candidate.routePath === entry.routePath
    );

    if (key === "" || entry.summary.trim() === "") {
      throw buildError(
        "glossary definition",
        entry.term,
        violation(
          "This glossary entry has an empty term or definition.",
          "The glossary shows the term beside its definition.",
          "give the entry a `term` and its own `summary` in `glossaryDefinitions` in `apps/site/scripts/content-lib.ts`."
        )
      );
    }

    if (page === undefined) {
      throw buildError(
        "glossary definition",
        entry.term,
        violation(
          `Missing teaching page: ${entry.routePath}.`,
          "Every glossary term links to the page that teaches it.",
          "point `routePath` in `glossaryDefinitions` at a published page, or write that page."
        )
      );
    }

    if (entry.summary.trim() === page.description.trim()) {
      throw buildError(
        "glossary definition",
        entry.term,
        violation(
          "This glossary definition copies the page summary.",
          "A glossary reader needs the term defined, not the page advertised.",
          "rewrite `summary` in `glossaryDefinitions` as a definition of the term itself."
        )
      );
    }

    if (entries.has(key)) {
      throw buildError(
        "glossary definition",
        entry.term,
        violation(
          "This glossary term is declared more than once.",
          "Each term has one definition.",
          "delete the duplicate entry from `glossaryDefinitions` in `apps/site/scripts/content-lib.ts`."
        )
      );
    }

    entries.set(key, entry);
  }

  return [...entries.values()].toSorted((left, right) =>
    left.term.localeCompare(right.term, "en", { sensitivity: "base" })
  );
};

export const assertGlossaryLinks = (
  entries: readonly GlossaryEntry[],
  pageRoutes: ReadonlySet<string>
): void => {
  for (const entry of entries) {
    if (!pageRoutes.has(entry.routePath)) {
      throw buildError(
        "glossary link",
        entry.term,
        violation(
          `Missing page: ${entry.routePath}.`,
          "The glossary would link readers to a page that does not exist.",
          "point the entry's `routePath` at a published page."
        )
      );
    }
  }
};

export const glossaryAgentMarkdown = (entries: readonly GlossaryEntry[]) =>
  [
    "# Glossary",
    "",
    ...entries.map(
      (entry) => `- ${entry.term} → ${entry.summary} → ${entry.routePath}`
    ),
    "",
  ].join("\n");

export const glossaryMarkdown = (entries: readonly GlossaryEntry[]) => {
  const lines = ["# Glossary", ""];
  let previousLetter = "";

  for (const entry of entries) {
    const letter = entry.term.charAt(0).toUpperCase();

    if (letter !== previousLetter) {
      lines.push(`## ${letter}`, "");
      previousLetter = letter;
    }

    lines.push(`- [${entry.term}](${entry.routePath}) → ${entry.summary}`, "");
  }

  return lines.join("\n");
};

export const loreTermTargets = (
  pages: readonly Pick<LorePageMetadata, "routePath" | "terms">[]
): readonly LoreTermTarget[] =>
  pages.flatMap((page) =>
    page.terms.map((term) => ({ routePath: page.routePath, term }))
  );

const escapedRegex = (value: string) =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const loreTermPattern = (targets: readonly LoreTermTarget[]) => {
  const terms = targets
    .map((target) => target.term)
    .toSorted((left, right) => right.length - left.length);

  return new RegExp(
    `(?<![\\p{L}\\p{N}_])(?<term>${terms.map(escapedRegex).join("|")})(?![\\p{L}\\p{N}_])`,
    "giu"
  );
};

export interface LoreHastNode {
  readonly type: string;
  readonly tagName?: string;
  readonly value?: string;
  children?: LoreHastNode[];
  properties?: { readonly href?: string };
}

export const isPlainEffect = (term: string, precedingText: string) =>
  term.toLowerCase() === "effect" &&
  (term !== "Effect" || /(?:^|[.!?]\s*)$/u.test(precedingText.trim()));

const matchesLoreTermForm = (
  target: LoreTermTarget,
  term: string | undefined,
  precedingText: string
) =>
  target.term.toLowerCase() !== "effect" ||
  (term === target.term && !isPlainEffect(term, precedingText));

const skippedByLoreLinker = new Set(["a", "code", "pre", "th"]);

export const linkLoreTerms = (
  targets: readonly LoreTermTarget[],
  selfRoute: string,
  linkedRoutes: Set<string>,
  limit = 12,
  wovenTerms: Map<string, string> = new Map<string, string>()
) => {
  const byTerm = new Map(
    targets.map((target) => [target.term.toLowerCase(), target])
  );

  const linkedTerms = new Set<string>();
  const linkedTermRoutes = new Set<string>();
  const pattern = loreTermPattern(targets);

  const visit = (node: LoreHastNode, linked: number): number => {
    if (
      node.tagName !== undefined &&
      (skippedByLoreLinker.has(node.tagName) || /^h[1-6]$/u.test(node.tagName))
    ) {
      return linked;
    }

    const children = node.children ?? [];
    let count = linked;

    for (let index = 0; index < children.length && count < limit; index += 1) {
      const child = children[index];

      if (child === undefined) {
        continue;
      }

      if (child.type !== "text" || child.value === undefined) {
        count = visit(child, count);
        continue;
      }

      const replacement: LoreHastNode[] = [];
      let cursor = 0;

      for (const match of child.value.matchAll(pattern)) {
        const term = match.groups?.term;

        const target =
          term === undefined ? undefined : byTerm.get(term.toLowerCase());

        const start = match.index;

        if (
          target === undefined ||
          !matchesLoreTermForm(target, term, child.value.slice(0, start)) ||
          target.routePath === selfRoute ||
          linkedTerms.has(target.term.toLowerCase()) ||
          linkedTermRoutes.has(target.routePath) ||
          start === undefined
        ) {
          continue;
        }

        const end = start + match[0].length;
        replacement.push(
          { type: "text", value: child.value.slice(cursor, start) },
          {
            children: [{ type: "text", value: child.value.slice(start, end) }],
            properties: { href: target.routePath },
            tagName: "a",
            type: "element",
          }
        );
        cursor = end;
        count += 1;
        linkedTerms.add(target.term.toLowerCase());
        linkedTermRoutes.add(target.routePath);
        linkedRoutes.add(target.routePath);
        wovenTerms.set(target.routePath, target.term);
      }

      if (replacement.length > 0) {
        replacement.push({ type: "text", value: child.value.slice(cursor) });
        children.splice(index, 1, ...replacement);
        index += replacement.length - 1;
      }
    }

    return count;
  };

  return () => (tree: LoreHastNode) => {
    visit(tree, 0);
  };
};

export const loreLinkTargets = (
  sourcePath: string,
  markdown: string,
  knownRoutes: ReadonlySet<string>
): readonly string[] => {
  const targets = new Set<string>();

  for (const href of contentLinkHrefs(
    markdown.replaceAll("__RATSTACK_ORIGIN__", "https://ratstack.sh"),
    false
  )) {
    const target = new URL(href, "https://ratstack.sh");

    const route = target.pathname.endsWith("/")
      ? target.pathname.slice(0, -1)
      : target.pathname;

    if (
      target.origin !== "https://ratstack.sh" ||
      !(
        target.pathname.startsWith("/lore/") ||
        target.pathname.startsWith("/systems/") ||
        (target.pathname.startsWith("/skills/") && knownRoutes.has(route))
      )
    ) {
      continue;
    }

    if (!knownRoutes.has(route)) {
      throw buildError(
        "lore link",
        sourcePath,
        violation(
          `linked lore page does not exist: ${route}.`,
          "Readers would follow the link to a 404.",
          "fix the link to an existing `/lore/` or `/systems/` route, or write the missing page under `.brain/`."
        )
      );
    }

    targets.add(route);
  }

  return [...targets];
};

export interface DebtEntry {
  readonly directive: string;
  readonly file: string;
  readonly kind: string;
  readonly line: number;
  readonly reason: string | undefined;
}

const DebtKind = Schema.Literals([
  "effect-diagnostics",
  "oxlint",
  "typescript",
]);

const DebtDiagnosticPayload = Schema.Struct({
  directive: Schema.String,
  kind: DebtKind,
  reason: Schema.optional(Schema.String),
});

const DebtLintSpan = Schema.Struct({
  column: Schema.Finite,
  length: Schema.Finite,
  line: Schema.Finite,
  offset: Schema.Finite,
});

const DebtLintDiagnostic = Schema.Struct({
  code: Schema.String,
  filename: Schema.String,
  labels: Schema.Array(Schema.Struct({ span: DebtLintSpan })),
  message: Schema.String,
  severity: Schema.Literals(["error", "warning"]),
});

const DebtLintOutput = Schema.Struct({
  diagnostics: Schema.Array(DebtLintDiagnostic),
  number_of_files: Schema.Finite,
  number_of_rules: Schema.Finite,
  start_time: Schema.Finite,
  threads_count: Schema.Finite,
});

export interface DebtLintResult {
  readonly entries: readonly DebtEntry[];
  readonly fileCount: number;
  readonly ruleCount: number;
}

export const assertSkillGroups = (
  skillNames: readonly string[],
  groups: readonly { readonly names: readonly string[] }[]
): void => {
  const groupedNames = new Set(groups.flatMap((group) => group.names));

  const ungrouped = skillNames
    .toSorted()
    .find((name) => !groupedNames.has(name));

  if (ungrouped !== undefined) {
    throw buildError(
      "skill grouping",
      `skills/${ungrouped}/SKILL.md`,
      violation(
        `Skill ${ungrouped} does not belong to a home-page group.`,
        "The home page lists every skill under a group, so an ungrouped skill disappears.",
        `add \`"${ungrouped}"\` to a group in \`skillGroups\` in \`apps/site/scripts/generate-content.ts\`.`
      )
    );
  }
};

export const isDebtSourcePath = (file: string) => {
  const segments = file.split("/");

  const excludedSegments = new Set([
    ".agent_sources",
    ".alchemy",
    ".turbo",
    "build",
    "coverage",
    "dist",
    "generated",
    "node_modules",
    "vendor",
  ]);

  if (
    segments.some((segment) => excludedSegments.has(segment)) ||
    file.startsWith("tools/oxlint/anti-slop/") ||
    /(?:\.generated|\.gen)\.[^.]+$/u.test(file)
  ) {
    return false;
  }

  const allowedRoot = /^(?:apps|packages|scripts|tools)\//u.test(file);
  const rootConfig = /^[^/]+\.config\.ts$/u.test(file);
  const sourceFile = /\.[cm]?[jt]sx?$/u.test(file);

  return sourceFile && (allowedRoot || rootConfig);
};

export const parseDebtLintOutput = (raw: string): DebtLintResult => {
  try {
    const output = Schema.decodeSync(Schema.fromJsonString(DebtLintOutput))(
      raw
    );

    const entries = output.diagnostics.map((diagnostic) => {
      if (diagnostic.code !== "rat-stack-debt(debt-ledger)") {
        throw new Error(`Unexpected lint rule: ${diagnostic.code}`);
      }

      const [label] = diagnostic.labels;

      if (label === undefined) {
        throw new Error(`Missing source location: ${diagnostic.filename}`);
      }

      const payload = Schema.decodeSync(
        Schema.fromJsonString(DebtDiagnosticPayload)
      )(diagnostic.message);

      return {
        directive: payload.directive,
        file: diagnostic.filename,
        kind: payload.kind,
        line: label.span.line,
        reason: payload.reason,
      };
    });

    return {
      entries: entries.toSorted(
        (left, right) =>
          left.file.localeCompare(right.file) ||
          left.line - right.line ||
          left.directive.localeCompare(right.directive)
      ),
      fileCount: output.number_of_files,
      ruleCount: output.number_of_rules,
    };
  } catch (error) {
    throw buildError("debt lint output", "oxlint JSON", error);
  }
};

const tableRowPrefix = "| cell |\n| --- |\n| ";

const firstCellHtml = (cell: string) => {
  let start: number | undefined;

  visitContentNodes(
    parseContentMarkdown(`${tableRowPrefix}${cell} |\n`),
    (node) => {
      const offset = node.position?.start.offset;

      if (node.type === "html" && offset !== undefined && start === undefined) {
        start = offset - tableRowPrefix.length;
      }
    }
  );

  return start;
};

const escapeCellHtml = (cell: string): string => {
  const start = firstCellHtml(cell);

  return start === undefined
    ? cell
    : escapeCellHtml(`${cell.slice(0, start)}\\${cell.slice(start)}`);
};

const escapeCellPipes = (cell: string) => {
  let escaped = "";
  let backslashes = 0;

  for (let index = 0; index < cell.length; index += 1) {
    const character = cell.charAt(index);

    escaped += character === "|" && backslashes % 2 === 0 ? "\\|" : character;
    backslashes = character === "\\" ? backslashes + 1 : 0;
  }

  return escaped;
};

const tableCell = (value: string) =>
  escapeCellHtml(escapeCellPipes(value.replaceAll(/\s+/gu, " ").trim()));

export const debtLedgerMarkdown = (entries: readonly DebtEntry[]) => {
  const counts = new Map<string, number>();

  for (const entry of entries) {
    counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
  }

  const countRows = [...counts]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([kind, count]) => `- **${kind}**: ${count}`);

  const rows = entries.map((entry) => {
    const link = `https://github.com/joelhooks/rat-stack/blob/main/${entry.file}#L${entry.line}`;
    const reason = entry.reason ?? "no reason given";

    return `- **[${entry.file}:${entry.line}](${link})**\n  - Directive: ${tableCell(entry.directive)}\n  - Reason: ${tableCell(reason)}`;
  });

  return [
    "# Debt ledger",
    "",
    '> "Prefer paying debt down."',
    "",
    `Total: **${entries.length}** directives.`,
    "",
    "## Count by directive kind",
    "",
    ...countRows,
    "",
    "The vendored `tools/oxlint/anti-slop/` plugin is excluded. It is Dillon Mulroy's code, not our debt.",
    "",
    "## Every directive",
    "",
    ...rows,
    "",
  ].join("\n");
};

export const internalRouteForLink = (
  href: string,
  pageRoute: string,
  origin = "https://ratstack.sh"
): string | undefined => resolveWikiLink(href, pageRoute, origin)?.route;

export const validateInternalLinks = (options: {
  readonly knownRoutes: ReadonlySet<string>;
  readonly pageRoute: string;
  readonly sourcePath: string;
  readonly text: string;
}): void => {
  for (const href of contentLinkHrefs(options.text)) {
    const target = resolveWikiLink(
      href,
      options.pageRoute,
      "https://ratstack.sh"
    );

    if (target === undefined) {
      continue;
    }

    const issue = checkWikiLink(
      href,
      target,
      { file: options.sourcePath, line: 1 },
      options.knownRoutes.has(target.route)
    );

    if (issue !== undefined) {
      throw buildError(
        `internal link ${href}`,
        issue.file,
        violation(issue.what, issue.why, issue.fix)
      );
    }
  }
};

export { copyPrompts } from "./component-data.ts";

export type { CopyPromptSpec } from "./component-data.ts";

export const renderBibliography = (sources: readonly BibliographySource[]) => {
  const registry = createComponentRegistry();
  const context = componentContext({ sources });

  const input = {
    attributes: {},
    children: contentRoot([]),
    name: "Sources",
    placement: "block",
  } satisfies ComponentInput;

  return {
    html: stringifyContentMarkdown(
      contentRoot(renderComponent(registry, "human", input, context))
    ).trim(),
    markdown:
      sources.length === 0
        ? ""
        : `\n\n${stringifyContentMarkdown(
            contentRoot(renderComponent(registry, "agent", input, context))
          )}`,
  };
};

interface ImageHastNode {
  readonly type: string;
  readonly tagName?: string;
  readonly value?: string;
  children?: ImageHastNode[];
  readonly properties?: { readonly src?: string };
}

const emptiedByImageRemoval = new Set(["a", "p"]);

const loadsFromThisSite = (source: string) =>
  source.startsWith("data:") ||
  (source.startsWith("/") && !source.startsWith("//"));

const carriesContent = (node: ImageHastNode) =>
  node.type !== "text" || (node.value ?? "").trim() !== "";

export const dropOffSiteImages = () => (tree: ImageHastNode) => {
  const keep = (node: ImageHastNode): boolean => {
    if (node.tagName === "img") {
      return loadsFromThisSite(node.properties?.src ?? "");
    }

    if (node.children === undefined) {
      return true;
    }

    const before = node.children.length;
    node.children = node.children.filter(keep);

    return (
      node.children.length === before ||
      !emptiedByImageRemoval.has(node.tagName ?? "") ||
      node.children.some(carriesContent)
    );
  };

  keep(tree);
};

export const withMarkdownTitle = (
  source: string,
  title: string,
  bodyHtml: string
): string =>
  countHtmlElements(bodyHtml, "h1") > 0
    ? source
    : `# ${title}\n\n${scanLeadingFrontmatterFence(source, title).body.trimStart()}`;

export const assertDocumentTitle = (html: string, sourcePath: string) => {
  const count = countHtmlElements(html, "h1");

  if (count !== 1) {
    throw buildError(
      "document title",
      sourcePath,
      violation(
        `Expected exactly one H1, found ${count}.`,
        "The H1 is the page title for readers, search, and the agent pointer.",
        "keep one `# Title` heading at the top, and demote any other to `##`."
      )
    );
  }
};

export const deriveAgentMarkdown = (
  source: string,
  sourcePath: string,
  registry = createComponentRegistry()
): string => {
  const render = isBrainSource(sourcePath)
    ? renderBrainMarkdown
    : renderSvxMarkdown;

  return render(source, "agent", { sourcePath }, registry);
};

export const deriveHtmlMarkdown = (
  source: string,
  sourcePath: string,
  renderPrompt: (spec: CopyPromptSpec) => string = () => "",
  registry = createComponentRegistry()
): string => {
  const render = isBrainSource(sourcePath)
    ? renderBrainMarkdown
    : renderSvxMarkdown;

  return render(
    source,
    "human",
    { sourcePath, renderCopyPrompt: renderPrompt },
    registry
  );
};

export const hasAudienceSyntax = (source: string) => {
  let found = false;
  visitContentNodes(parseContentMarkdown(source), (node) => {
    if (
      node.type === "html" &&
      htmlTokens(node.value).some(
        (token) => token.name.charAt(0) >= "A" && token.name.charAt(0) <= "Z"
      )
    ) {
      found = true;
    }
  });

  return found;
};

interface IcoImage {
  readonly bytes: Uint8Array;
  readonly size: number;
}

export const encodeIco = (images: readonly IcoImage[]): Uint8Array => {
  const headerSize = 6 + images.length * 16;

  const total = images.reduce(
    (length, image) => length + image.bytes.length,
    headerSize
  );

  const ico = new Uint8Array(total);
  const view = new DataView(ico.buffer);
  view.setUint16(2, 1, true);
  view.setUint16(4, images.length, true);
  let offset = headerSize;

  for (const [index, image] of images.entries()) {
    const entry = 6 + index * 16;
    view.setUint8(entry, image.size % 256);
    view.setUint8(entry + 1, image.size % 256);
    view.setUint16(entry + 4, 1, true);
    view.setUint16(entry + 6, 32, true);
    view.setUint32(entry + 8, image.bytes.length, true);
    view.setUint32(entry + 12, offset, true);
    ico.set(image.bytes, offset);
    offset += image.bytes.length;
  }

  return ico;
};

const skipTags = new Set([
  "a",
  "code",
  "pre",
  "kbd",
  "samp",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "nav",
  "button",
  "svg",
  "textarea",
  "style",
  "script",
]);

const skipClasses = new Set([
  "agent-pointer",
  "news-callout",
  "bibliography",
  "page-connections",
  "code-snippet",
]);

export const linkGlossaryHtml = (
  html: string,
  terms: readonly GlossaryEntry[],
  route: string
) => {
  const document = parseDocument(html, {
    withStartIndices: true,
    withEndIndices: true,
    decodeEntities: false,
  });

  const [main] = DomUtils.getElementsByTagName("main", document.children);

  if (main === undefined) {
    return html;
  }

  const weave = firstUseLinker(terms, route);
  const output: string[] = [];
  let cursor = 0;

  const visit = (node: (typeof document.children)[number]): void => {
    if (node.type === ElementType.Tag) {
      if (
        skipTags.has(node.name) ||
        (node.attribs.class ?? "")
          .split(" ")
          .some((name) => skipClasses.has(name))
      ) {
        return;
      }

      for (const child of node.children) {
        visit(child);
      }
    }

    if (
      node.type !== ElementType.Text ||
      node.startIndex === null ||
      node.endIndex === null
    ) {
      return;
    }

    const linked = weave(
      node.data,
      (label, href) => `<a href="${href}">${label}</a>`
    );

    if (linked !== node.data) {
      output.push(html.slice(cursor, node.startIndex), linked);
      cursor = node.endIndex + 1;
    }
  };

  if (route === "/glossary") {
    const ids = new Map(
      terms.map((entry) => [entry.term, glossarySlug(entry.term)])
    );

    for (const li of DomUtils.getElementsByTagName("li", main.children)) {
      const [link] = DomUtils.getElementsByTagName("a", li.children);

      const slug =
        link === undefined ? undefined : ids.get(DomUtils.textContent(link));

      if (slug !== undefined && li.startIndex !== null) {
        output.push(html.slice(cursor, li.startIndex + 3), ` id="${slug}"`);
        cursor = li.startIndex + 3;
      }
    }
  } else {
    visit(main);
  }

  return output.join("") + html.slice(cursor);
};
