import type { GuideEntry } from "@rat-stack/capability/guide";
import type { SearchOutput } from "@rat-stack/core/contracts";

import { agentNextActions } from "./agent-guide.js";
import {
  agentPointerMarkdown,
  originToken,
} from "./bundled-content.generated.js";
import type {
  ContentCatalogData as ContentCatalog,
  ContentResource,
} from "./content-data.js";
import { sitemapPaths } from "./content-routes.js";
import {
  a2aAgentCard,
  agentSkillsIndex,
  apiCatalog,
  ardManifest,
  mcpServerCard,
  mcpToolsListExample,
} from "./content.js";
import { tokenmaxxTitle } from "./house-ad-copy.js";
import { canonicalMarkdownLinks } from "./markdown-links.js";

export interface AgentGuideFacts {
  readonly tools: readonly GuideEntry[];
  readonly toolBytes: ReadonlyMap<string, number>;
  readonly llmsFullBytes: number;
}

export const formatBytes = (bytes: number) => {
  if (bytes < 1000) {
    return `${bytes} B`;
  }

  if (bytes < 100_000) {
    return `${(bytes / 1000).toFixed(1)} KB`;
  }

  if (bytes < 1_000_000) {
    return `${Math.round(bytes / 1000)} KB`;
  }

  return `${(bytes / 1_000_000).toFixed(1)} MB`;
};

const approximateTokens = (bytes: number) => {
  const tokens = bytes / 4;

  return tokens < 1000
    ? `about ${Math.round(tokens)} tokens`
    : `about ${Math.round(tokens / 1000)}k tokens`;
};

const utf8Bytes = (text: string) => new TextEncoder().encode(text).byteLength;

const tableCell = (text: string) =>
  text.replaceAll("|", "\\|").replaceAll("\n", " ");

const sizeOf = (facts: AgentGuideFacts, name: string) => {
  const bytes = facts.toolBytes.get(name);

  return bytes === undefined ? "varies" : formatBytes(bytes);
};

const callOf = (entry: GuideEntry) =>
  `\`${entry.name}(${JSON.stringify(entry.example ?? {})})\``;

const inputsOf = (entry: GuideEntry) =>
  entry.inputs.length === 0
    ? "none"
    : entry.inputs
        .map((input) => `\`${input.name}\`${input.required ? "*" : ""}`)
        .join(", ");

const jobsTable = (facts: AgentGuideFacts) =>
  [
    "| Job | Cheapest call | Typical size |",
    "| --- | --- | --- |",
    ...facts.tools.flatMap((entry) =>
      entry.job === undefined
        ? []
        : [
            `| ${tableCell(entry.job)} | ${callOf(entry)} | ${sizeOf(facts, entry.name)} |`,
          ]
    ),
  ].join("\n");

const toolTable = (facts: AgentGuideFacts) =>
  [
    "| Tool | What it does | Inputs | Typical size |",
    "| --- | --- | --- | --- |",
    ...facts.tools.map(
      (entry) =>
        `| \`${entry.method} ${entry.path}\` | ${tableCell(entry.summary)} | ${inputsOf(entry)} | ${sizeOf(facts, entry.name)} |`
    ),
  ].join("\n");

const pageBytes = (catalog: ContentCatalog) =>
  new Map(catalog.pages.map((page) => [page.routePath, page] as const));

const childCount = (catalog: ContentCatalog, routePath: string) =>
  catalog.pageRoutes.filter((route) => route.startsWith(`${routePath}/`))
    .length;

const isSection = (routePath: string) =>
  /^\/[a-z][a-z-]*$/u.test(routePath) && routePath !== "/log";

const markdownPath = (routePath: string) =>
  routePath.endsWith(".md") ? routePath : `${routePath}.md`;

const countLabel = (count: number, unit: string) =>
  count === 0 ? "" : `${count} ${unit}${count === 1 ? "" : "s"}, `;

const sectionLine = (
  catalog: ContentCatalog,
  routePath: string,
  title: string,
  bytes: number
) => {
  const count =
    routePath === "/glossary"
      ? countLabel(catalog.glossaryTerms.length, "term")
      : countLabel(childCount(catalog, routePath), "page");

  return `- [${title}](${markdownPath(routePath)}): ${count}${formatBytes(bytes)}`;
};

const repoFiles = (catalog: ContentCatalog) => {
  const sizes = pageBytes(catalog);

  return catalog.resources.filter(
    (resource) =>
      resource.kind === "law" &&
      /^\/[^/]+$/u.test(resource.routePath) &&
      resource.routePath !== "/log" &&
      !isSection(resource.routePath) &&
      sizes.has(resource.routePath)
  );
};

export const resourcesIndexMarkdown = (catalog: ContentCatalog) => {
  const sizes = pageBytes(catalog);

  const entries = catalog.resources.filter((resource) =>
    resource.routePath.startsWith("/resources/")
  );

  return [
    "# Resources",
    "",
    agentPointerMarkdown.trim(),
    "",
    `${entries.length} reference pages. Each size is the page's Markdown.`,
    "",
    ...entries.map(
      (resource) =>
        `- [${resource.title}](${resource.routePath}): ${resource.description} ${formatBytes(sizes.get(resource.routePath)?.bytes ?? 0)}.`
    ),
    "",
  ].join("\n");
};

const sitemapGroup = (routePath: string) => {
  const segments = routePath.split("/").filter((segment) => segment !== "");

  return segments.length < 2 ? "Top-level pages" : `/${segments[0]}`;
};

export const sitemapMarkdown = (catalog: ContentCatalog) => {
  const sizes = pageBytes(catalog);

  const titles = new Map<string, string>(
    catalog.resources.map((resource) => [resource.routePath, resource.title])
  );

  const paths = sitemapPaths(catalog.pageRoutes);
  const groups = new Map<string, string[]>([["Top-level pages", []]]);

  for (const path of paths) {
    const group = sitemapGroup(path);
    groups.set(group, [...(groups.get(group) ?? []), path]);
  }

  return [
    "# ratstack.sh sitemap",
    "",
    agentPointerMarkdown.trim(),
    "",
    `${paths.length} pages, the same list as [sitemap.xml](/sitemap.xml). Each size is the page's Markdown.`,
    "",
    ...[...groups].flatMap(([group, routes]) => [
      `## ${group}`,
      "",
      ...routes.map((route) => {
        const page = sizes.get(route);
        const title = page?.title ?? titles.get(route) ?? route;

        return `- [${title}](${route})${page === undefined ? "" : `: ${formatBytes(page.bytes)}`}`;
      }),
      "",
    ]),
  ].join("\n");
};

const indexSection = (
  origin: string,
  catalog: ContentCatalog,
  facts: AgentGuideFacts
) => {
  const sizes = pageBytes(catalog);

  const sections = catalog.pages
    .filter((page) => isSection(page.routePath))
    .toSorted((left, right) => left.routePath.localeCompare(right.routePath))
    .map((page) =>
      sectionLine(catalog, page.routePath, page.title, page.bytes)
    );

  const resourceCount = catalog.resources.filter((resource) =>
    resource.routePath.startsWith("/resources/")
  ).length;

  return [
    "## Indexes",
    "",
    ...sections,
    `- [Resources](/resources.md): ${resourceCount} pages, ${formatBytes(utf8Bytes(resourcesIndexMarkdown(catalog)))}`,
    `- [Sitemap](/sitemap.md): every page with its size, ${formatBytes(utf8Bytes(sitemapMarkdown(catalog)))}`,
    "",
    "Repo files:",
    "",
    ...repoFiles(catalog).map(
      (resource) =>
        `- [${resource.routePath.slice(1)}](${resource.routePath}): ${formatBytes(sizes.get(resource.routePath)?.bytes ?? 0)}. ${resource.description}`
    ),
    `- [llms-full.txt](${origin}/llms-full.txt): ${formatBytes(facts.llmsFullBytes)}, ${approximateTokens(facts.llmsFullBytes)}. Every rule, lore page, skill, prompt and the glossary in one response. Too big to read for one question; search instead.`,
  ].join("\n");
};

const discoveryCards = (origin: string, catalog: ContentCatalog) =>
  [
    [
      "/.well-known/mcp.json",
      "MCP server card",
      JSON.stringify(mcpServerCard(origin)),
    ],
    [
      "/.well-known/agent-card.json",
      "A2A agent card",
      JSON.stringify(a2aAgentCard(origin)),
    ],
    [
      "/.well-known/ai-catalog.json",
      "AI catalog",
      JSON.stringify(ardManifest(origin)),
    ],
    [
      "/.well-known/api-catalog",
      "API catalog",
      JSON.stringify(apiCatalog(origin)),
    ],
    [
      "/.well-known/agent-skills/index.json",
      "every skill with its digest",
      JSON.stringify(agentSkillsIndex(catalog)),
    ],
  ] as const;

const a2aBody = JSON.stringify({
  id: 1,
  jsonrpc: "2.0",
  method: "message/send",
  params: {
    message: {
      messageId: "1",
      parts: [{ kind: "text", text: "What is a cartridge?" }],
      role: "user",
    },
  },
});

const connectSection = (origin: string, catalog: ContentCatalog) => `## Connect

- **HTTP:** \`POST ${origin}/api/<name>\` with a JSON body; no key. Full schemas are in [openapi.json](${origin}/openapi.json).
- **MCP:** point a client at \`${origin}/mcp\`. Protocol 2026-07-28 is stateless and has no \`initialize\` handshake: every request sends \`MCP-Protocol-Version\`, \`Mcp-Method\`, and the \`params._meta\` block shown here. Older clients (2025-11-25 back to 2024-11-05) send \`initialize\` as usual and get a session of their own.

\`\`\`sh
${mcpToolsListExample(origin)}
\`\`\`

- **A2A:** \`POST ${origin}/a2a\` answers a question with search excerpts; use MCP or HTTP for the other tools.

\`\`\`sh
curl --request POST '${origin}/a2a' --header 'content-type: application/json' \\
  --data '${a2aBody}'
\`\`\`

- **Discovery cards:** ${discoveryCards(origin, catalog)
  .map(
    ([path, label, card]) =>
      `[${path}](${origin}${path}) (${label}, ${formatBytes(utf8Bytes(card))})`
  )
  .join(", ")}.
- **Limits:** each IP may make 120 API or MCP requests per 60 seconds. \`execute\` also allows 6 calls per IP and 300 total per 60 seconds.

### Run code: one program instead of several calls

\`POST /api/execute\` or the MCP \`execute\` tool runs \`code\` as the body of an async function. Call tools as \`await tools.<name>(input)\`, and find signatures with \`await tools.$codemode.search({ query })\`. \`return\` sets \`result\`; \`console.log\` output appears in \`logs\`. Imports, \`fetch\` and \`joinInterest\` are unavailable.

\`\`\`js
const found = await tools.search({ query: "cartridges", limit: 1 });
const page = await tools.read({ id: found.matches[0].id });
return { title: page.title, id: page.id };
\`\`\`

\`\`\`sh
curl --request POST '${origin}/api/execute' \\
  --header 'content-type: application/json' \\
  --data '{"code":"return 1 + 1"}'
\`\`\`

The response is \`{"logs":[],"result":2,"toolCalls":[],"truncated":false}\`. A failed program returns HTTP 422 with \`_tag: "ExecuteError"\`, \`kind\`, \`message\`, and the same logs, call history, and truncation fields.`;

const pinsSection = (catalog: ContentCatalog) =>
  `## Stack pins

${catalog.stackPins.map((pin) => `\`${pin.name}\` ${pin.version}`).join(", ")}. Every workspace pin is in [pins.md](/pins.md).`;

const floorSection = `## Smallest useful floor

This repo is a reference, not a starting point. A new project needs five pieces before anything else. Copy these, not the whole stack:

1. **Strict types.** [\`tsconfig.base.json\`](https://github.com/joelhooks/rat-stack/blob/main/tsconfig.base.json) turns on \`strict\`. Once the project uses Effect, add the Effect language service rules there too; \`pnpm typecheck\` then fails on a floating Effect or an Effect warning.
2. **Type-aware lint.** [\`oxlint.config.ts\`](https://github.com/joelhooks/rat-stack/blob/main/oxlint.config.ts).
3. **A format check.** [\`oxfmt.config.ts\`](https://github.com/joelhooks/rat-stack/blob/main/oxfmt.config.ts), run as \`oxfmt --check\`.
4. **Behavior tests.** Vitest; prefer properties over examples. Effect code uses \`@effect/vitest\` with \`it.effect\`, as in [\`packages/events/test/\`](https://github.com/joelhooks/rat-stack/tree/main/packages/events/test).
5. **A commit hook that runs all four, an agent guard, and CI.** [\`lefthook.yml\`](https://github.com/joelhooks/rat-stack/blob/main/lefthook.yml) runs \`pnpm check\`, then \`pnpm test\`. [\`scripts/vcs-command-policy.js\`](https://github.com/joelhooks/rat-stack/blob/main/scripts/vcs-command-policy.js) refuses \`--no-verify\`, \`git commit -n\`, \`LEFTHOOK=0\`, \`core.hooksPath\` and other hook bypasses. Agent harnesses apply it to shell commands: Pi through [\`.pi/extensions/git-interceptor/\`](https://github.com/joelhooks/rat-stack/tree/main/.pi/extensions/git-interceptor), Claude Code through [\`.claude/settings.json\`](https://github.com/joelhooks/rat-stack/blob/main/.claude/settings.json) and Cursor through [\`.cursor/hooks.json\`](https://github.com/joelhooks/rat-stack/blob/main/.cursor/hooks.json). The guard stops an agent in one of those harnesses, not a person or a script: from a plain terminal, git still honors every bypass. [CI](https://github.com/joelhooks/rat-stack/blob/main/.github/workflows/ci.yml) runs the same checks on every pull request, and that catches everyone else.

The Effect pieces are for projects that use Effect. Don't add Effect only to satisfy this list.

Prove the floor before building on it: commit a type error and watch the hook refuse it, then have the agent try \`git commit --no-verify\` and watch its harness refuse that too. "Hooks passed" with no refusal shown is not proof.

Alchemy, Effect UI, the cartridges and the content build are optional. Add each one when the project needs it.`;

export const llmsText = (
  origin: string,
  catalog: ContentCatalog,
  facts: AgentGuideFacts
) => {
  const sample = catalog.sizeSample;

  return `# ratstack.sh

> Which call answers your question on ratstack.sh, and how big the answer is. Rat Stack builds an app and its cloud infrastructure in one TypeScript program.

## How to read this site

Every page is Markdown by default, and a \`.md\` suffix returns the same bytes. Send \`Accept: text/html\` only when you need the human page: [${sample.routePath}](${origin}${sample.routePath}.md) is ${formatBytes(sample.markdownBytes)} as Markdown and at least ${formatBytes(sample.htmlBytes)} as HTML. Sizes below are UTF-8 bytes; divide by four for tokens.

## Choose the next action

${jobsTable(facts)}

## Tools

${facts.tools.length} tools, generated from the capability catalog. Call each over HTTP, MCP or code mode. \`*\` marks a required input; sizes come from the example call above or a call with no input.

${toolTable(facts)}

${connectSection(origin, catalog)}

${indexSection(origin, catalog, facts)}

${pinsSection(catalog)}

${floorSection}

${agentNextActions(origin, tokenmaxxTitle)}`;
};

const chromeFreeResources = (resources: readonly ContentResource[]) => {
  const seen = new Set<string>();

  return resources.filter((resource) => {
    if (seen.has(resource.bodyMarkdown)) {
      return false;
    }

    seen.add(resource.bodyMarkdown);

    return true;
  });
};

export const llmsFullBody = (
  origin: string,
  catalog: ContentCatalog,
  resources: readonly ContentResource[]
) =>
  [
    ...chromeFreeResources(resources).map(
      (resource) =>
        `\n---\n\n# ${resource.routePath}\n\nSource: ${resource.sourcePath}\nSHA-256: ${resource.digest}\n\n${canonicalMarkdownLinks(resource.bodyMarkdown, resource.routePath, origin)}`
    ),
    `\n---\n\n# /glossary\n\n${canonicalMarkdownLinks(catalog.glossaryIndexMarkdown.replace(agentPointerMarkdown, ""), "/glossary", origin)}`,
  ]
    .join("\n")
    .replaceAll(originToken, origin);

const llmsFullHeader = (origin: string, bytes: number) =>
  `# ratstack.sh full corpus

${agentPointerMarkdown.trim()}

> Every rule, lore page, skill, prompt and the glossary in one response: ${formatBytes(bytes)}, ${approximateTokens(bytes)}. To answer one question, start with the [agent guide](${origin}/llms.txt) and search instead.
`;

export const llmsFullText = (
  origin: string,
  catalog: ContentCatalog,
  resources: readonly ContentResource[]
) => {
  const body = llmsFullBody(origin, catalog, resources);
  const estimate = utf8Bytes(body) + utf8Bytes(llmsFullHeader(origin, 0)) + 8;

  return `${llmsFullHeader(origin, estimate)}${body}`;
};

export const searchResultsMarkdown = (
  query: string,
  found: typeof SearchOutput.Type
) =>
  [
    `# Search: ${query}`,
    "",
    agentPointerMarkdown.trim(),
    "",
    `${found.total} ${found.total === 1 ? "match" : "matches"}, best first. Read a match with \`read({ id })\`; \`POST /api/search\` returns the same results as JSON.`,
    "",
    ...found.matches.flatMap((match, index) => [
      `${index + 1}. [${match.title}](${match.routePath}): ${match.kind}, id \`${match.id}\``,
      `   ${match.excerpt}`,
    ]),
    "",
  ].join("\n");
