import { searchCopy } from "../../web/src/features/docs-copy.ts";
import { publishAgentGuide } from "./agent-discovery.ts";

const searchDescription =
  "In a browser, search runs on the page. Requested as Markdown, `/search?q=` returns the matches from the same `search` capability.";

export const searchPageText = [
  `# ${searchCopy.heading}`,
  "",
  `${searchCopy.intro} Add a query to the URL to open its matches, for example \`/search?q=cartridge\`.`,
  "",
  "[How this works](/lore/a-browser-send-follows-one-path) follows the request from the browser. See [how search handles invalid filters](/lore/error-model#how-do-i-handle-errors-in-effect).",
  "",
  ...(publishAgentGuide
    ? [
        'Pass a result id to `neighbors` to explore related resources. Try `path({ from: "skills/effect-style", to: "code/search-kinds" })` to find the implementation.',
        "",
        `${searchDescription} Agents and scripts can also call it directly:`,
        "",
        "- the `search` and `read` tools on the [MCP server](/mcp)",
        "- `/api/search` and `/api/read` in the [HTTP API](/openapi.json)",
        "- the [agent guide](/llms.txt) for everything else",
      ]
    : [searchDescription]),
  "",
].join("\n");

export const errorActionsMarkdown = [
  "- [Home](/)",
  "- [Glossary](/glossary)",
  "- [Lore](/lore)",
  "- [Systems](/systems)",
  "- [Change log](/log)",
  ...(publishAgentGuide ? ["- [Agent guide](/llms.txt)"] : []),
  "",
].join("\n");
