import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

import { isPublicHttpsUrl } from "./public-host.js";
import {
  SUGGESTION_SOURCE_MAX_LENGTH,
  SuggestionSourceUnreachable,
} from "./suggestion-source-unreachable.js";
import {
  SUGGESTION_TICKET_TTL_MINUTES,
  SuggestionTicketRefused,
} from "./suggestion-ticket-refused.js";
import { SuggestionsBusy } from "./suggestions-busy.js";
import { SuggestionsOffline } from "./suggestions-offline.js";

export {
  SUGGESTION_SOURCE_MAX_LENGTH,
  SuggestionSourceUnreachable,
  sourceUnreachableMessage,
} from "./suggestion-source-unreachable.js";

export {
  SUGGESTION_TICKET_REFUSED,
  SUGGESTION_TICKET_TTL_MINUTES,
  SuggestionTicketRefused,
} from "./suggestion-ticket-refused.js";

export { SUGGESTIONS_BUSY, SuggestionsBusy } from "./suggestions-busy.js";

export {
  SUGGESTIONS_OFFLINE,
  SuggestionsOffline,
} from "./suggestions-offline.js";

export const SUGGESTION_REVIEW =
  "Thanks. A person reviews every suggestion before anything is published.";

export const SUGGESTION_TICKET_SOURCE = "suggest";

export const SUGGESTION_SOURCES_MAX = 5;

export const SUGGESTION_REASON_MAX = 500;

const issueForms = {
  news: "https://github.com/joelhooks/rat-stack/issues/new?template=cafe-news.yml",
  project:
    "https://github.com/joelhooks/rat-stack/issues/new?template=cafe-project.yml",
  other: "https://github.com/joelhooks/rat-stack/issues/new/choose",
} as const;

export { isPublicHttpsUrl } from "./public-host.js";

const isUnsafeReasonCode = (code: number) =>
  code <= 0x08 ||
  (code >= 0x0b && code <= 0x1f) ||
  (code >= 0x7f && code <= 0x9f) ||
  code === 0x06_1c ||
  code === 0x20_0e ||
  code === 0x20_0f ||
  (code >= 0x20_2a && code <= 0x20_2e) ||
  (code >= 0x20_66 && code <= 0x20_69);

export const hasUnsafeReasonCharacter = (value: string) => {
  for (const character of value) {
    if (isUnsafeReasonCode(character.codePointAt(0) ?? 0)) {
      return true;
    }
  }

  return false;
};

export const suggestionRoutePattern =
  /^\/[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/u;

export const SuggestionSource = Schema.String.check(
  Schema.isMaxLength(SUGGESTION_SOURCE_MAX_LENGTH),
  Schema.makeFilter((value) =>
    isPublicHttpsUrl(value)
      ? undefined
      : "Each source must be a public https URL on a public hostname, with no credentials, port, IP address, private or tailnet name, or ratstack.sh address."
  )
).annotate({
  description:
    "A public https URL a reviewer can open: the thing you suggest first, then supporting links.",
});

export const SuggestionSources = Schema.Array(SuggestionSource).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(SUGGESTION_SOURCES_MAX)
);

export const SuggestionReason = Schema.String.check(
  Schema.isMaxLength(SUGGESTION_REASON_MAX),
  Schema.makeFilter((value) =>
    value.trim().length > 0 ? undefined : "Give a short reason."
  ),
  Schema.makeFilter((value) =>
    hasUnsafeReasonCharacter(value)
      ? "Write the reason as plain text, without control or text-direction characters."
      : undefined
  )
).annotate({
  description: `Why it belongs on ratstack.sh, in at most ${SUGGESTION_REASON_MAX} characters.`,
});

export const SuggestionRoute = Schema.String.check(
  Schema.isMaxLength(200),
  Schema.isPattern(suggestionRoutePattern)
).annotate({
  description:
    "An existing ratstack.sh route this corrects, such as /lore/effect.",
});

export const SuggestionTicket = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096)
).annotate({
  description: `A single-use suggestion ticket from https://ratstack.sh/suggest. It covers one suggestion and expires ${SUGGESTION_TICKET_TTL_MINUTES} minutes after it is issued.`,
});

export const SuggestionKind = Schema.Literals([
  "news",
  "project",
  "person",
  "lore",
  "video",
]);

export const SuggestionReceipt = Schema.Struct({
  item: Schema.String,
  outcome: Schema.Literals(["new", "merged"]),
  message: Schema.Literal(SUGGESTION_REVIEW),
});

export const SuggestionFailure = Schema.Union([
  SuggestionsOffline,
  SuggestionsBusy,
  SuggestionTicketRefused,
  SuggestionSourceUnreachable,
]);

const baseInput = {
  sources: SuggestionSources,
  reason: SuggestionReason,
  ticket: SuggestionTicket,
};

const describe = (job: string, form: string) =>
  [
    job,
    "Get a single-use ticket from https://ratstack.sh/suggest first, and send one or more public https sources with a short reason.",
    "The receipt names the canonical URL and says whether it is new or merged with an earlier suggestion. Nothing is published from this call: a person reviews the queue, keeps or drops each item, and turns kept items into content through a reviewed pull request.",
    `People without an agent can use the issue form at ${form}.`,
  ].join(" ");

const annotations = { openWorld: true, readOnly: false } as const;

const exampleTicket = "<ticket from https://ratstack.sh/suggest>";

const exampleOf = (source: string, reason: string) => ({
  reason,
  sources: [source],
  ticket: exampleTicket,
});

export const suggestNewsContract = defineContract("suggestNews", {
  guide: {
    example: exampleOf(
      "https://example.com/blog/effect-release",
      "A release Effect users should hear about"
    ),
    job: "Suggest a news item for review",
  },
  annotations: { ...annotations, title: "Suggest news" },
  description: describe(
    "Suggest a news item, release or post about Effect, XState, Alchemy or the rat-stack for the ratstack.sh news feed. Put the story's own URL first.",
    issueForms.news
  ),
  failure: SuggestionFailure,
  input: Schema.Struct(baseInput),
  output: SuggestionReceipt,
});

export const suggestProjectContract = defineContract("suggestProject", {
  guide: {
    example: exampleOf(
      "https://github.com/example/effect-project",
      "An Effect project for the directory"
    ),
    job: "Suggest a project for review",
  },
  annotations: { ...annotations, title: "Suggest a project" },
  description: describe(
    "Suggest a project for the ratstack.sh directory. Put the project's repository or home page first.",
    issueForms.project
  ),
  failure: SuggestionFailure,
  input: Schema.Struct(baseInput),
  output: SuggestionReceipt,
});

export const suggestPersonContract = defineContract("suggestPerson", {
  guide: {
    example: exampleOf(
      "https://example.com/@builder",
      "Ships useful Effect videos every week"
    ),
    job: "Suggest a person for review",
  },
  annotations: { ...annotations, title: "Suggest a person or channel" },
  description: describe(
    "Suggest a person or channel for Ratstack All Stars. Put their main profile or channel URL first.",
    issueForms.other
  ),
  failure: SuggestionFailure,
  input: Schema.Struct(baseInput),
  output: SuggestionReceipt,
});

export const suggestLoreContract = defineContract("suggestLore", {
  guide: {
    example: {
      ...exampleOf(
        "https://effect.website/docs",
        "The page cites an older Effect API"
      ),
      route: "/lore/cartridges",
    },
    job: "Suggest a lore page or correction for review",
  },
  annotations: { ...annotations, title: "Suggest lore or a correction" },
  description: describe(
    "Suggest a new lore page, or a correction to an existing page by naming its route. A correction collapses onto that route; the sources back the change.",
    issueForms.other
  ),
  failure: SuggestionFailure,
  input: Schema.Struct({
    ...baseInput,
    route: Schema.optionalKey(SuggestionRoute),
  }),
  output: SuggestionReceipt,
});

export const suggestVideoContract = defineContract("suggestVideo", {
  guide: {
    example: exampleOf(
      "https://www.youtube.com/watch?v=example",
      "A clear talk on Effect services"
    ),
    job: "Suggest a video for review",
  },
  annotations: { ...annotations, title: "Suggest a video" },
  description: describe(
    "Suggest a video for Ratstack Tube. Put the video's own URL first.",
    issueForms.other
  ),
  failure: SuggestionFailure,
  input: Schema.Struct(baseInput),
  output: SuggestionReceipt,
});

export const suggestionContracts = [
  suggestNewsContract,
  suggestProjectContract,
  suggestPersonContract,
  suggestLoreContract,
  suggestVideoContract,
] as const;

export const suggestionKindOf = {
  suggestNews: "news",
  suggestProject: "project",
  suggestPerson: "person",
  suggestLore: "lore",
  suggestVideo: "video",
} as const satisfies Record<
  (typeof suggestionContracts)[number]["name"],
  typeof SuggestionKind.Type
>;

export type SuggestionInput = typeof suggestLoreContract.input.Type;

export type SuggestionOutput = typeof SuggestionReceipt.Type;
