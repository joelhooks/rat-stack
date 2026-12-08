import { originToken } from "./bundled-content.generated.js";
import type { ContentCatalogData as ContentCatalog } from "./content-data.js";
import { markdownDiscoveryLinks } from "./content-links.js";
import { agentSkillPath, sitemapPaths } from "./content-routes.js";

export {
  authMarkdown,
  noVerifyMarkdown,
  staticContentVersion,
  staticAssetGeneration,
  tokenmaxxMarkdown,
} from "./bundled-content.generated.js";

export { agentSkillPath, publicPaths } from "./content-routes.js";

export const markdownDocument = (origin: string, catalog: ContentCatalog) =>
  catalog.homeMarkdownTemplate.replaceAll(originToken, origin);

const mcpToolsListBody = JSON.stringify({
  id: "rat-stack-tools",
  jsonrpc: "2.0",
  method: "tools/list",
  params: {
    _meta: {
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": {
        name: "rat-stack-example",
        version: "0.1.0",
      },
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    },
  },
});

export const mcpToolsListExample = (origin: string) =>
  [
    `curl --request POST '${origin}/mcp' \\`,
    "  --header 'accept: application/json, text/event-stream' \\",
    "  --header 'content-type: application/json' \\",
    "  --header 'MCP-Protocol-Version: 2026-07-28' \\",
    "  --header 'Mcp-Method: tools/list' \\",
    `  --data '${mcpToolsListBody}'`,
  ].join("\n");

export const mcpProtocolVersions = [
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export const mcpVersionText = (origin: string) =>
  `ratstack.sh MCP supports protocol versions ${mcpProtocolVersions.join(", ")} at ${origin}/mcp.\nProtocol 2026-07-28 is stateless and has no initialize handshake; send the version header, Mcp-Method header, and params._meta shown in the worked tools/list request.\nOlder clients (2025-11-25 back to 2024-11-05) send initialize as usual and get a session of their own.\nSee ${origin}/llms.txt for the complete curl example.\n`;

export const glossaryIndex = (catalog: ContentCatalog) =>
  catalog.glossaryIndexMarkdown;

export const skillIndex = (catalog: ContentCatalog) =>
  catalog.skillIndexMarkdown;

export const loreIndex = (catalog: ContentCatalog) => catalog.loreIndexMarkdown;

export const systemsIndex = (catalog: ContentCatalog) =>
  catalog.systemsIndexMarkdown;

export const robotsText = `User-agent: *
Allow: /
Content-Signal: ai-train=no, search=yes, ai-input=yes

User-agent: GPTBot
User-agent: OAI-SearchBot
User-agent: ChatGPT-User
User-agent: ClaudeBot
User-agent: Claude-SearchBot
User-agent: Claude-User
User-agent: PerplexityBot
User-agent: Perplexity-User
User-agent: Google-Extended
User-agent: Amazonbot
User-agent: anthropic-ai
User-agent: Bytespider
User-agent: CCBot
User-agent: Applebot-Extended
Allow: /
Content-Signal: ai-train=no, search=yes, ai-input=yes

Sitemap: https://ratstack.sh/sitemap.xml
`;

export const sitemapXml = (
  origin: string,
  catalog: ContentCatalog
) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapPaths(catalog.pageRoutes)
  .map((path) => {
    const resource = catalog.resources.find(
      (entry) => entry.routePath === path
    );

    const lastmod = resource?.dateModified ?? resource?.datePublished;

    return `  <url><loc>${origin}${path}</loc>${lastmod === undefined ? "" : `<lastmod>${lastmod}</lastmod>`}</url>`;
  })
  .join("\n")}
</urlset>
`;

const serviceLinkHeaders = [
  `</.well-known/api-catalog>; rel="api-catalog"`,
  `</.well-known/mcp.json>; rel="service-desc"; type="application/json"`,
  `</.well-known/agent-card.json>; rel="service-desc"; type="application/a2a+json"`,
  `</.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/json"`,
  `</.well-known/agent-skills/index.json>; rel="describedby"; type="application/json"`,
];

export const linkHeaderForPage = (
  pagePath: string | undefined,
  origin: string
) =>
  [
    ...serviceLinkHeaders,
    ...(pagePath !== undefined &&
    (pagePath.endsWith(".md") || pagePath === "/log")
      ? [
          `<${origin}${pagePath === "/log.md" ? "/log" : pagePath}>; rel="canonical"`,
        ]
      : []),
    ...markdownDiscoveryLinks(pagePath ?? "/")
      .filter((link) => pagePath !== undefined || link.rel !== "alternate")
      .map((link) => `<${link.href}>; rel="${link.rel}"; type="${link.type}"`),
  ].join(", ");

export const linkHeader = linkHeaderForPage("/", "https://ratstack.sh");

export const agentSkillsIndex = (catalog: ContentCatalog) => ({
  $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
  skills: catalog.resources
    .filter((resource) => resource.kind === "skill")
    .map((skill) => ({
      description: skill.description,
      digest: `sha256:${skill.digest}`,
      name: skill.name,
      type: "skill-md",
      url: agentSkillPath(skill.name),
    })),
});

export const apiCatalog = (origin: string) => ({
  linkset: [
    {
      anchor: `${origin}/mcp`,
      "service-desc": [
        {
          href: `${origin}/.well-known/mcp.json`,
          type: "application/json",
        },
        {
          href: `${origin}/openapi.json`,
          type: "application/json",
        },
      ],
      "service-doc": [{ href: `${origin}/llms.txt`, type: "text/markdown" }],
    },
  ],
});

export const mcpServerCard = (origin: string) => ({
  authentication: { required: false },
  capabilities: {
    prompts: {},
    resources: {},
    tools: {},
  },
  protocolVersion: "2026-07-28",
  protocolVersions: mcpProtocolVersions,
  serverInfo: { name: "sh.ratstack/rat-stack", version: "0.2.0" },
  transport: { endpoint: `${origin}/mcp`, type: "streamable-http" },
  "x-ratstack-example": mcpToolsListExample(origin),
});

export const a2aAgentCard = (origin: string) => ({
  capabilities: {
    extendedAgentCard: false,
    pushNotifications: false,
    streaming: false,
  },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  description:
    "Answers questions about rat-stack by searching and reading its public files.",
  name: "Rat Stack",
  skills: [
    {
      description:
        "Answer a rat-stack question by searching the public law and skills, then reading the matching sources.",
      examples: [
        "How do I add a capability?",
        "Where does lifecycle state live?",
      ],
      id: "answer-rat-stack-question",
      name: "Answer a rat-stack question",
      tags: ["rat-stack", "documentation", "source-grounded"],
    },
  ],
  supportedInterfaces: [
    {
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
      url: `${origin}/a2a`,
    },
  ],
  version: "0.1.0",
});

export const ardManifest = (origin: string) => ({
  entries: [
    {
      displayName: "Rat Stack MCP",
      identifier: "urn:air:ratstack.sh:server:mcp",
      representativeQueries: [
        "how do I add a capability",
        "show the rat-stack project law",
      ],
      type: "application/mcp-server-card+json",
      url: `${origin}/.well-known/mcp.json`,
    },
    {
      displayName: "Rat Stack A2A Agent",
      identifier: "urn:air:ratstack.sh:agent:a2a",
      representativeQueries: [
        "answer a question about rat-stack",
        "where does rat-stack lifecycle state live",
      ],
      type: "application/a2a+json",
      url: `${origin}/.well-known/agent-card.json`,
    },
  ],
  host: {
    displayName: "Rat Stack",
    identifier: "did:web:ratstack.sh",
  },
  specVersion: "1.0",
});
