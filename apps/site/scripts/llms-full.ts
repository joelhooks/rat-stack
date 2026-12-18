import { approximateTokens, formatBytes, utf8Bytes } from "../src/byte-size.ts";
import { canonicalMarkdownLinks } from "../src/markdown-links.ts";
import { publishAgentGuide } from "./agent-discovery.ts";

export interface LlmsFullPage {
  readonly bodyMarkdown: string;
  readonly digest: string;
  readonly routePath: string;
  readonly sourcePath: string;
}

export interface LlmsFullSource {
  readonly agentPointer: string;
  readonly glossaryIndexMarkdown: string;
  readonly origin: string;
  readonly pages: readonly LlmsFullPage[];
}

const distinctBodies = (pages: readonly LlmsFullPage[]) => {
  const seen = new Set<string>();

  return pages.filter((page) => {
    if (seen.has(page.bodyMarkdown)) {
      return false;
    }

    seen.add(page.bodyMarkdown);

    return true;
  });
};

const linkBase = "https://llms-full.invalid";

const body = (source: LlmsFullSource) =>
  [
    ...distinctBodies(source.pages).map(
      (page) =>
        `\n---\n\n# ${page.routePath}\n\nSource: ${page.sourcePath}\nSHA-256: ${page.digest}\n\n${canonicalMarkdownLinks(page.bodyMarkdown, page.routePath, linkBase)}`
    ),
    `\n---\n\n# /glossary\n\n${canonicalMarkdownLinks(source.glossaryIndexMarkdown.replace(source.agentPointer, ""), "/glossary", linkBase)}`,
  ]
    .join("\n")
    .replaceAll(linkBase, source.origin);

const header = (source: LlmsFullSource, bytes: number) =>
  `# ratstack.sh full corpus

${source.agentPointer.trim()}

> Rules, lore, systems, skills, prompts, videos, community profiles, news, the directory and the glossary in one response: ${formatBytes(bytes)}, ${approximateTokens(bytes)}. To answer one question, start with the [agent guide](${source.origin}/llms.txt) and search instead.
`;

export const llmsFullText = (source: LlmsFullSource) => {
  if (!publishAgentGuide) {
    return "";
  }

  const text = body(source);
  const estimate = utf8Bytes(text) + utf8Bytes(header(source, 0)) + 8;

  return `${header(source, estimate)}${text}`;
};
