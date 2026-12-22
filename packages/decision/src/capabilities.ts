import { implement } from "@rat-stack/capability/implement";
import { Effect, Option } from "effect";

import {
  decisionReadContract,
  decisionSubmitContract,
  decisionUndoContract,
} from "./contracts.js";
import {
  readFromStore,
  submitThroughTransport,
  undoThroughTransport,
} from "./ports.js";
import { submissionOf, undoRequestOf } from "./submission.js";

export const decisionReadCapabilities = [
  implement(
    decisionReadContract,
    Effect.fnUntraced(function* readDecision({ decisionId }) {
      const record = yield* readFromStore(decisionId);

      return { record: Option.getOrNull(record) };
    })
  ),
] as const;

export const decisionPersonCapabilities = [
  implement(decisionSubmitContract, ({ decisionId, intent, ...decision }) =>
    submitThroughTransport(
      submissionOf({ ...decision, id: decisionId }, intent)
    )
  ),
  implement(decisionUndoContract, ({ decisionId, revision }) =>
    undoThroughTransport(undoRequestOf({ id: decisionId, revision }))
  ),
] as const;
