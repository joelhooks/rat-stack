import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

import { SuggestionSourceUnreachable } from "./suggestion-source-unreachable.js";
import { SuggestionTicketRefused } from "./suggestion-ticket-refused.js";
import { SuggestionsBusy } from "./suggestions-busy.js";
import { SuggestionsOffline } from "./suggestions-offline.js";

export {
  SuggestionSourceUnreachable,
  sourceUnreachableMessage,
} from "./suggestion-source-unreachable.js";

export {
  SUGGESTION_TICKET_REFUSED,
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

const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;

export const isPublicHttpsUrl = (value: string) => {
  if (!URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);

  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    url.hostname.includes(".") &&
    !url.hostname.endsWith(".localhost") &&
    !url.hostname.startsWith("[") &&
    !ipv4.test(url.hostname)
  );
};

export const SuggestionSource = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((value) =>
    isPublicHttpsUrl(value)
      ? undefined
      : "Each source must be a public https URL with a hostname, no credentials and no port."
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
  )
).annotate({
  description: `Why it belongs on ratstack.sh, in at most ${SUGGESTION_REASON_MAX} characters.`,
});

export const SuggestionRoute = Schema.String.check(
  Schema.isMaxLength(200),
  Schema.isPattern(/^\/[a-z0-9][a-z0-9/_-]*$/u)
).annotate({
  description:
    "An existing ratstack.sh route this corrects, such as /lore/effect.",
});

export const SuggestionTicket = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096)
).annotate({
  description:
    "A single-use suggestion ticket from https://ratstack.sh/suggest. One ticket per suggestion.",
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

export const suggestNewsContract = defineContract("suggestNews", {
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
