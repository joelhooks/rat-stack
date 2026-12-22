import { Effect } from "effect";

import { contentDigest } from "../src/digest.ts";
import { OpenDecision } from "../src/open-decision.command.ts";
import { SubmitDecision } from "../src/submit-decision.command.ts";
import { DecisionId, PersonTap } from "../src/values.ts";
import type { CardDraft } from "../src/values.ts";

type Draft = typeof CardDraft.Type;

export const cardId = DecisionId.make("card-1");

export const draft: Draft = {
  title: "Publish the synthetic digest",
  statusSummary: "The draft is ready.",
  choices: [
    { value: "approve", label: "Approve", receiptLabel: "Approved" },
    { value: "decline", label: "Decline" },
  ],
  rows: [
    {
      key: "intro",
      label: "Intro",
      options: [
        { value: "keep", label: "Keep it" },
        { value: "cut", label: "Cut it" },
      ],
    },
  ],
  bucket: "urgent",
  need: "approval",
  ownerDesk: "press",
  sideChatRef: { environmentId: "env-1", threadId: "side-1" },
};

export const open = (card: Partial<Draft> = {}) =>
  new OpenDecision({ card: { ...draft, ...card } });

export const submit = Effect.fnUntraced(function* submit(
  overrides: Partial<ConstructorParameters<typeof SubmitDecision>[0]> = {}
) {
  return new SubmitDecision({
    values: { choice: "approve" },
    rows: { intro: "cut" },
    note: "Ship {{name}}'s version.",
    contentDigest: yield* contentDigest(draft),
    cardRevision: 0,
    submissionKey: "a1",
    provenance: PersonTap.make({
      receiptId: "receipt-1",
      surface: "web",
    }),
    ...overrides,
  });
});
