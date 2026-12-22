import { Context, Effect, Option } from "effect";

import { DecisionStore } from "./decision-store.js";
import type { SubmitFailure, UndoFailure } from "./failures/index.js";
import type {
  Submission,
  SubmitReceipt,
  UndoReceipt,
  UndoRequest,
} from "./schema.js";

export { DecisionStore } from "./decision-store.js";

export class DecisionTransport extends Context.Service<
  DecisionTransport,
  {
    readonly submit: (
      submission: typeof Submission.Type
    ) => Effect.Effect<typeof SubmitReceipt.Type, typeof SubmitFailure.Type>;
    readonly undo: (
      request: typeof UndoRequest.Type
    ) => Effect.Effect<typeof UndoReceipt.Type, typeof UndoFailure.Type>;
  }
>()("@rat-stack/decision/ports/DecisionTransport") {}

export const submitThroughTransport = Effect.fn("DecisionTransport.submit")(
  function* submitThroughTransport(submission: typeof Submission.Type) {
    yield* Effect.annotateCurrentSpan({
      "decision.id": submission.decisionId,
      "decision.intent": submission.intent._tag,
      "decision.revision": submission.revision,
    });
    const transport = yield* DecisionTransport;

    const receipt = yield* transport
      .submit(submission)
      .pipe(
        Effect.tapError(({ _tag }) =>
          Effect.annotateCurrentSpan("decision.outcome", _tag)
        )
      );

    yield* Effect.annotateCurrentSpan("decision.outcome", receipt._tag);

    return receipt;
  }
);

export const undoThroughTransport = Effect.fn("DecisionTransport.undo")(
  function* undoThroughTransport(request: typeof UndoRequest.Type) {
    yield* Effect.annotateCurrentSpan({
      "decision.id": request.decisionId,
      "decision.revision": request.revision,
    });
    const transport = yield* DecisionTransport;

    const receipt = yield* transport
      .undo(request)
      .pipe(
        Effect.tapError(({ _tag }) =>
          Effect.annotateCurrentSpan("decision.outcome", _tag)
        )
      );

    yield* Effect.annotateCurrentSpan("decision.outcome", "Undone");

    return receipt;
  }
);

export const readFromStore = Effect.fn("DecisionStore.read")(
  function* readFromStore(decisionId: string) {
    yield* Effect.annotateCurrentSpan("decision.id", decisionId);
    const store = yield* DecisionStore;
    const record = yield* store.read(decisionId);

    yield* Effect.annotateCurrentSpan(
      "decision.outcome",
      Option.match(record, {
        onNone: () => "Missing",
        onSome: ({ _tag }) => _tag,
      })
    );

    return record;
  }
);
