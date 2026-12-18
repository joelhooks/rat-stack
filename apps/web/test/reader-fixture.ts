import { Option } from "effect";

import { ReaderBlock } from "../src/client/reader-document.js";
import type { ReaderPageFlags } from "../src/client/reader/model.js";

export const promptFixture = {
  id: "start-prompt",
  label: "Copy the start prompt",
  showText: false,
  text: "Read https://ratstack.sh/llms.txt and start a rat-stack project.",
};

export const readerFlagsFixture: ReaderPageFlags = {
  agentMarkdown: Option.none(),
  bibliography: [],
  blocks: [ReaderBlock.cases.CopyPrompt.make({ id: promptFixture.id })],
  bodyNodes: Option.none(),
  breadcrumb: Option.none(),
  codeFences: [],
  copyPrompts: [promptFixture],
  heading: "Rat Stack",
  motion: Option.none(),
  newsTitle: Option.none(),
  origin: "https://ratstack.sh",
  page: {
    generation: "0".repeat(64),
    metadata: {
      canonicalPath: "/",
      description: "A fixture page with one copy prompt.",
      discoveryLinks: [
        { rel: "describedby", href: "/llms.txt", type: "text/markdown" },
      ],
      jsonLd: "none",
      ogImageAlt: "A rat beside the page title.",
      ogImagePath: "/og.png",
      robots: "noindex",
      title: "Rat Stack",
    },
    path: "/",
    sourcePath: "README.md",
    status: 200,
  },
  references: Option.none(),
  snippets: [],
  terms: [],
  tube: Option.none(),
};
