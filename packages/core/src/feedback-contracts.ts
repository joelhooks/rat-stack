import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

import { FeedbackBusy } from "./feedback-busy.js";
import { FeedbackOffline } from "./feedback-offline.js";
import { FeedbackUnconfirmed } from "./feedback-unconfirmed.js";
import { hasUnsafeReasonCharacter } from "./suggest-contracts.js";

export { FEEDBACK_BUSY, FeedbackBusy } from "./feedback-busy.js";

export { FEEDBACK_OFFLINE, FeedbackOffline } from "./feedback-offline.js";

export {
  FEEDBACK_UNCONFIRMED,
  FeedbackUnconfirmed,
} from "./feedback-unconfirmed.js";

export const FEEDBACK_RECEIVED =
  "Thanks. The report is in a private inbox that the app's owners triage. Nothing from it is published.";

export const FEEDBACK_SUBJECT_MAX = 120;

export const FEEDBACK_TEXT_MAX = 2000;

export const FEEDBACK_WORKAROUND_MAX = 1000;

export const FEEDBACK_AGENT_MAX = 80;

const plainText = (max: number, description: string) =>
  Schema.String.check(
    Schema.isMaxLength(max),
    Schema.makeFilter((value) =>
      value.trim().length > 0 ? undefined : "Write at least one word."
    ),
    Schema.makeFilter((value) =>
      hasUnsafeReasonCharacter(value)
        ? "Write plain text, without control or text-direction characters."
        : undefined
    )
  ).annotate({ description });

export const FeedbackKind = Schema.Literals([
  "bug",
  "confusing",
  "missing_capability",
  "wrong_docs",
  "other",
]).annotate({
  description:
    "bug: a tool or page misbehaved. confusing: an instruction or result was unclear. missing_capability: you looked for something that does not exist. wrong_docs: documentation disagrees with behavior. other: anything else.",
});

export const SendFeedbackInput = Schema.Struct({
  kind: FeedbackKind,
  subject: plainText(
    FEEDBACK_SUBJECT_MAX,
    `The tool, route, command or page the report is about, such as \`search\` or \`/lore/effect\`, in at most ${FEEDBACK_SUBJECT_MAX} characters. Use \`general\` when it is about the app as a whole.`
  ),
  expected: plainText(
    FEEDBACK_TEXT_MAX,
    `What you expected to happen, in at most ${FEEDBACK_TEXT_MAX} characters.`
  ),
  actual: plainText(
    FEEDBACK_TEXT_MAX,
    `What happened instead, in at most ${FEEDBACK_TEXT_MAX} characters.`
  ),
  workaround: Schema.optionalKey(
    plainText(
      FEEDBACK_WORKAROUND_MAX,
      `What you did instead, if anything, in at most ${FEEDBACK_WORKAROUND_MAX} characters.`
    )
  ),
  agent: Schema.optionalKey(
    plainText(
      FEEDBACK_AGENT_MAX,
      `Your agent or client name, such as \`codex\` or \`claude-code\`, in at most ${FEEDBACK_AGENT_MAX} characters.`
    )
  ),
});

export const FeedbackReceipt = Schema.Struct({
  id: Schema.String,
  outcome: Schema.Literals(["new", "merged"]),
  message: Schema.Literal(FEEDBACK_RECEIVED),
});

export const FeedbackFailure = Schema.Union([
  FeedbackOffline,
  FeedbackBusy,
  FeedbackUnconfirmed,
]);

export const sendFeedbackContract = defineContract("send_feedback", {
  annotations: {
    idempotent: false,
    openWorld: false,
    readOnly: false,
    title: "Send feedback",
  },
  description: [
    "Report a problem. Covers a tool that failed or returned a wrong result, an unclear instruction, a capability you looked for and could not find, or docs that disagree with behavior.",
    "Send one report per problem, in your own words. Do not include secrets, credentials, personal data, or text copied from the person you are working for.",
    "The receipt names the report's id and says whether it is new or merged with an identical earlier report. Reports go to a private inbox and are never published.",
  ].join(" "),
  failure: FeedbackFailure,
  input: SendFeedbackInput,
  output: FeedbackReceipt,
});
