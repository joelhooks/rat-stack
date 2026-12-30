import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";

import { choicesHash, contentDigest, specificsHash } from "./digest.ts";
import type {
  CardBody,
  CardDraft,
  CardPatch,
  CardRecord,
  Choice,
} from "./values.ts";
import { defaultUndoForMs } from "./values.ts";

type Body = typeof CardBody.Type;

type Draft = Schema.Schema.Type<typeof CardDraft>;

type Patch = typeof CardPatch.Type;

const offered = (
  choices: readonly (typeof Choice.Type)[],
  suggest: string | undefined
) => (choices.some(({ value }) => value === suggest) ? suggest : undefined);

const revisionAfter = (
  prior: Pick<Body, "cardRevision" | "contentDigest"> | null,
  digest: string
) => {
  if (prior === null) {
    return 0;
  }

  return prior.contentDigest === digest
    ? prior.cardRevision
    : prior.cardRevision + 1;
};

export const composeBody = Effect.fn("DecisionDomain.composeBody")(
  function* composeBody(
    draft: Draft,
    prior: Pick<Body, "cardRevision" | "contentDigest"> | null
  ): Effect.fn.Return<Body> {
    const digest = yield* contentDigest(draft);

    const specifics =
      draft.guard === undefined ? undefined : yield* specificsHash(draft.guard);

    return {
      title: draft.title,
      statusSummary: draft.statusSummary,
      facts: draft.facts,
      why: draft.why,
      autoExpandContext: draft.autoExpandContext,
      choices: draft.choices,
      suggest: offered(draft.choices, draft.suggest),
      rows: draft.rows,
      guard: draft.guard,
      threadRef: draft.threadRef,
      reversible: draft.reversible,
      sideChatRef: draft.sideChatRef,
      bucket: draft.bucket,
      need: draft.need,
      ownerDesk: draft.ownerDesk,
      undoForMs: draft.undoForMs ?? defaultUndoForMs,
      cardRevision: revisionAfter(prior, digest),
      contentDigest: digest,
      choicesHash: yield* choicesHash(draft.choices, draft.rows),
      specificsHash: specifics,
    };
  }
);

const patched = <A>(change: A | null | undefined, current: A | undefined) =>
  change === undefined ? current : (change ?? undefined);

export const applyPatch = (
  record: typeof CardRecord.Type,
  patch: Patch,
  bucket: Body["bucket"]
): Draft => ({
  title: patch.title ?? record.title,
  statusSummary: patch.statusSummary ?? record.statusSummary,
  choices: patch.choices ?? record.choices,
  facts: patched(patch.facts, record.facts),
  why: patched(patch.why, record.why),
  autoExpandContext: patch.autoExpandContext ?? record.autoExpandContext,
  suggest: patched(patch.suggest, record.suggest),
  rows: patched(patch.rows, record.rows),
  guard: patched(patch.guard, record.guard),
  threadRef: patched(patch.threadRef, record.threadRef),
  reversible: patched(patch.reversible, record.reversible),
  sideChatRef: patched(patch.sideChatRef, record.sideChatRef),
  bucket,
  need: record.need,
  ownerDesk: record.ownerDesk,
  undoForMs: record.undoForMs,
});
