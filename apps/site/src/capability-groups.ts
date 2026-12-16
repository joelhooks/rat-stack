import {
  backlinksContract,
  getFlagContract,
  getPromptContract,
  learnCardContract,
  learnDeckContract,
  learnNextContract,
  learnRecordContract,
  listCafeNewsContract,
  listCafeProjectsContract,
  listChannelsContract,
  listFlagsContract,
  communityNeighborsContract,
  listPeopleContract,
  listPromptsContract,
  mentionsContract,
  neighborsContract,
  pathContract,
  siteNeighborsContract,
  peopleForContract,
  readContract,
  readPersonContract,
  searchContract,
  searchPeopleContract,
  swagStockContract,
  swagWallContract,
} from "@rat-stack/core/contracts";

interface GroupContract {
  readonly name: string;
}

export interface CapabilityGroup {
  readonly contracts: readonly GroupContract[];
  readonly examples: readonly string[];
  readonly id: string;
  readonly job: string;
  readonly name: string;
  readonly tags: readonly string[];
}

export const capabilityGroups = [
  {
    contracts: [searchContract, readContract],
    examples: [
      "Which exact effect version does rat-stack pin?",
      "How do I add a capability?",
    ],
    id: "answer-rat-stack-question",
    job: "Search the law, skills, lore, systems, prompts, RatTube videos, glossary terms and All Stars, then read the matching documents.",
    name: "Answer a rat-stack question",
    tags: ["rat-stack", "documentation", "search", "source-grounded"],
  },
  {
    contracts: [
      backlinksContract,
      neighborsContract,
      mentionsContract,
      pathContract,
      siteNeighborsContract,
    ],
    examples: [
      "What links to the cartridges page?",
      "How does the fence connect to cartridges?",
    ],
    id: "traverse-lore",
    job: "Follow a search id to related pages, people, code, tests and rules.",
    name: "Traverse the lore graph",
    tags: ["lore", "graph"],
  },
  {
    contracts: [
      communityNeighborsContract,
      listPeopleContract,
      listChannelsContract,
      readPersonContract,
      searchPeopleContract,
      peopleForContract,
    ],
    examples: ["Who works with Foldkit and D1?", "Who is Devin Jameson?"],
    id: "find-all-stars",
    job: "Find people and channels doing public work with Cloudflare, Alchemy, Foldkit or Effect, with sourced evidence.",
    name: "Find Ratstack All Stars",
    tags: ["people", "all-stars"],
  },
  {
    contracts: [listCafeNewsContract, listCafeProjectsContract],
    examples: [
      "What shipped in Effect this week?",
      "Which projects use Alchemy?",
    ],
    id: "read-news",
    job: "List reviewed news and projects built on Cloudflare, Alchemy, Foldkit and Effect.",
    name: "Read Ratstack news and projects",
    tags: ["news", "projects"],
  },
  {
    contracts: [listPromptsContract, getPromptContract],
    examples: ["Give me the hill-climb prompt."],
    id: "copy-a-prompt",
    job: "List and read copyable prompts to paste into an agent.",
    name: "Copy an agent prompt",
    tags: ["prompts"],
  },
  {
    contracts: [
      learnNextContract,
      learnCardContract,
      learnRecordContract,
      learnDeckContract,
    ],
    examples: ["Teach me the next rat-stack concept."],
    id: "learn-rat-stack",
    job: "Learn rat-stack one concept at a time; the caller keeps progress and the server stores nothing.",
    name: "Learn rat-stack",
    tags: ["learn"],
  },
  {
    contracts: [listFlagsContract, getFlagContract],
    examples: ["Which feature flags does the site declare?"],
    id: "read-flags",
    job: "List declared feature flags and read one flag's current value.",
    name: "Read feature flags",
    tags: ["flags"],
  },
  {
    contracts: [swagStockContract, swagWallContract],
    examples: [
      "Which ratstack shirts are left in large?",
      "What is on the ratstack wall of shame?",
    ],
    id: "see-swag",
    job: "See which ratstack shirts and hats are left, where they ship, and the wall of agent confessions a person published. A hat takes a confessed sin and a shirt a killed mutant; requests start at https://ratstack.sh/swag.",
    name: "See ratstack swag",
    tags: ["swag"],
  },
] as const satisfies readonly CapabilityGroup[];

export const groupedCapabilityNames = (
  groups: readonly CapabilityGroup[] = capabilityGroups
) => groups.flatMap((group) => group.contracts.map(({ name }) => name));

export const a2aSkills = (
  origin: string,
  groups: readonly CapabilityGroup[] = capabilityGroups
) =>
  groups.map((group) => ({
    description: `${group.job} Tools: ${group.contracts.map(({ name }) => name).join(", ")}, on MCP at ${origin}/mcp or POST ${origin}/api/<name>. Over A2A, ask in plain words: the reply quotes the best-matching documents with their sources. Call the tools for structured answers.`,
    examples: group.examples,
    id: group.id,
    name: group.name,
    tags: group.tags,
  }));
