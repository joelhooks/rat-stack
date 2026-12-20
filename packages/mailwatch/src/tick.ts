import { watchActor } from "@rat-stack/capability/actor-watch";
import {
  createEffectActor,
  createEffectLogic,
  setupEffect,
  waitFor,
} from "@xstate/effect";
import {
  Cause,
  Clock,
  Effect,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect";
import { types } from "xstate";

import { bodyLookupFor } from "./body-matches.ts";
import {
  AdvanceCursor,
  ConfirmFire,
  ObserveFreshness,
  RecordBackstop,
  StagePage,
  WatchId,
  Watches,
  findAccount,
  overlapWindow,
  roster,
  staleThreshold,
} from "./mailwatch-model.ts";
import type { BackstopFinding } from "./mailwatch-model.ts";
import {
  Delivery,
  DeliveryReceipt,
  DeliveryRequest,
  Identifier,
  MailboxSources,
  LiveCursor,
} from "./ports.ts";
import { dueForBackstop, replyByCheck, sourceIsStale } from "./rules.ts";

const Tick = Schema.Struct({ id: WatchId, account: Identifier });

const Reason = Schema.Literals([
  "source-unavailable",
  "body-search-unsupported",
  "reply-lookup-unavailable",
  "watch-changed",
  "actor-failed",
  "delivery-unconfirmed",
]);

export class TickFailed extends Schema.TaggedError<
  TickFailed,
  { readonly brand: unique symbol }
>()("TickFailed", {
  reason: Reason,
  cause: Schema.optionalKey(Schema.Unknown),
}) {
  override get message() {
    return `Mailwatch tick did not complete (${this.reason}). Check its source or delivery and run the tick again.`;
  }
}

const readWatch = Effect.fn("Mailwatch.readWatch")(function* readWatch({
  id,
  account,
}: typeof Tick.Type) {
  const watches = yield* Watches;
  const state = yield* watches.get(roster);

  const entry = state.watches.find(
    (item) => item.watch.id === id && item.active
  );

  const source = entry && findAccount(entry, account);

  if (!entry || !source || !entry.watch.sources.includes(account)) {
    return yield* new TickFailed({ reason: "watch-changed" });
  }

  return { entry, source };
});

const freshnessOutcome = (
  wasStale: boolean,
  stale: boolean,
  unavailable: boolean
) => {
  if (unavailable) {
    return "source-unavailable";
  }

  if (stale) {
    return "stale";
  }

  return wasStale ? "recovered" : "fresh";
};

const stage = Effect.fn("Mailwatch.stage")(function* stage(
  target: typeof Tick.Type
) {
  const { id, account } = target;
  const sources = yield* MailboxSources;
  const watches = yield* Watches;
  const { entry: before, source } = yield* readWatch(target);

  const result = yield* sources.forAccount(account).pipe(
    Effect.flatMap(
      Effect.fnUntraced(function* readPage(mailbox) {
        const bodyLookup = yield* bodyLookupFor(before.watch, mailbox);

        const page = yield* mailbox.listSince(
          LiveCursor.make({
            after: source.cursor,
            overlapMs: overlapWindow(before.watch),
          })
        );

        return { page, bodyLookup };
      })
    ),
    Effect.result
  );

  if (
    Result.isFailure(result) &&
    Predicate.isTagged(result.failure, "BodySearchUnsupported")
  ) {
    return Option.some(new TickFailed({ reason: "body-search-unsupported" }));
  }

  const now = yield* Clock.currentTimeMillis;

  const syncedAt = Result.isSuccess(result)
    ? result.success.page.syncedAt
    : null;

  const stale = sourceIsStale(now, syncedAt, staleThreshold(before.watch));

  const freshness = yield* watches
    .send(
      roster,
      new ObserveFreshness({
        id,
        account,
        revision: before.revision,
        now,
        syncedAt,
      })
    )
    .pipe(
      Effect.mapError(
        (cause) => new TickFailed({ reason: "watch-changed", cause })
      )
    );

  yield* Effect.annotateCurrentSpan(
    "outcome",
    freshnessOutcome(source.stale, stale, Result.isFailure(result))
  );

  if (Result.isFailure(result)) {
    return Option.some(new TickFailed({ reason: "source-unavailable" }));
  }

  if (stale || syncedAt === null) {
    return Option.none<TickFailed>();
  }

  if (source.stagedCursor !== null) {
    return yield* checkBackstop(target, now, syncedAt);
  }

  const {
    page: { messages, nextCursor },
    bodyLookup,
  } = result.success;

  const bodyResult = bodyLookup
    ? yield* bodyLookup(messages, new Set(before.seen)).pipe(Effect.result)
    : Result.succeed([]);

  if (Result.isFailure(bodyResult)) {
    return Option.some(new TickFailed({ reason: "source-unavailable" }));
  }

  yield* watches
    .send(
      roster,
      new StagePage({
        id,
        account,
        revision: before.revision + freshness.events.length,
        next: nextCursor,
        bodyMatches: bodyResult.success,
        messages: messages.map(
          ({
            messageId,
            threadId,
            date,
            from,
            direction,
            subject,
            invite,
          }) => ({
            messageId,
            threadId,
            date,
            from,
            direction,
            subject,
            invite: invite ?? false,
          })
        ),
      })
    )
    .pipe(
      Effect.mapError(
        (cause) => new TickFailed({ reason: "watch-changed", cause })
      )
    );

  return yield* checkBackstop(target, now, syncedAt);
});

const checkBackstop = Effect.fn("Mailwatch.checkBackstop")(
  function* checkBackstop(
    target: typeof Tick.Type,
    now: number,
    syncedAt: number
  ) {
    const { id, account } = target;
    const sources = yield* MailboxSources;
    const watches = yield* Watches;
    const { entry } = yield* readWatch(target);
    const window = entry.watch.replyWithinMs;

    if (window === undefined) {
      return Option.none<TickFailed>();
    }

    const findings: (typeof BackstopFinding.Type)[] = [];

    const due = entry.candidates.filter(
      (candidate) =>
        candidate.account === account &&
        dueForBackstop(candidate.date, syncedAt, now, window)
    );

    for (const candidate of due) {
      const replies = yield* sources.forAccount(account).pipe(
        Effect.flatMap((source) =>
          source.repliesIn(candidate.threadId, candidate.date)
        ),
        Effect.option
      );

      if (Option.isSome(replies)) {
        findings.push({
          messageId: candidate.messageId,
          answered: replies.value.some((reply) =>
            replyByCheck(reply, candidate, now)
          ),
        });
      }
    }

    yield* watches
      .send(
        roster,
        new RecordBackstop({ id, account, revision: entry.revision, findings })
      )
      .pipe(
        Effect.mapError(
          (cause) => new TickFailed({ reason: "watch-changed", cause })
        )
      );

    if (due.length !== findings.length) {
      yield* Effect.annotateCurrentSpan("outcome", "reply-lookup-unavailable");

      return Option.some(
        new TickFailed({ reason: "reply-lookup-unavailable" })
      );
    }

    yield* Effect.annotateCurrentSpan(
      "outcome",
      findings.some(({ answered }) => !answered) ? "unanswered" : "checked"
    );

    return Option.none<TickFailed>();
  }
);

const stagePage = createEffectLogic({
  schemas: { input: Tick },
  effect: ({ input }) => stage(input),
});

const nextFire = createEffectLogic({
  schemas: { input: Tick },
  effect: ({ input }) =>
    readWatch(input).pipe(
      Effect.map(({ entry }) =>
        entry.pending.find((fire) => fire.account === input.account)
      )
    ),
});

const sendFire = Effect.fn("Mailwatch.deliver")(function* deliver(
  request: typeof DeliveryRequest.Type
) {
  const delivery = yield* Delivery;

  const receipt = yield* delivery
    .send(request)
    .pipe(
      Effect.mapError(
        (cause) => new TickFailed({ reason: "delivery-unconfirmed", cause })
      )
    );

  yield* Effect.annotateCurrentSpan("outcome", "received");

  return receipt;
});

const deliver = createEffectLogic({
  schemas: { input: Schema.Option(DeliveryRequest) },
  effect: ({ input }) =>
    Option.match(input, {
      onSome: sendFire,
      onNone: () =>
        Effect.die(new Error("Mailwatch cannot send without a pending fire")),
    }),
});

const confirmFire = Effect.fn("Mailwatch.confirm")(function* confirm(
  id: string,
  fireId: string,
  receipt: typeof DeliveryReceipt.Type
) {
  const watches = yield* Watches;
  yield* watches.send(roster, new ConfirmFire({ id, fireId, receipt }));
});

const confirm = createEffectLogic({
  schemas: {
    input: Schema.Struct({
      ...Tick.fields,
      request: Schema.Option(DeliveryRequest),
      receipt: Schema.Option(DeliveryReceipt),
    }),
  },
  effect: ({ input }) =>
    Option.isSome(input.request) && Option.isSome(input.receipt)
      ? confirmFire(input.id, input.request.value.fireId, input.receipt.value)
      : Effect.die(
          new Error(
            "Mailwatch cannot confirm without a receipt for the pending fire"
          )
        ),
});

const advanceCursor = Effect.fn("Mailwatch.advance")(function* advance(
  target: typeof Tick.Type
) {
  const watches = yield* Watches;
  yield* watches.send(roster, new AdvanceCursor(target));
});

const advance = createEffectLogic({
  schemas: { input: Tick },
  effect: ({ input }) => advanceCursor(input),
});

interface TickContext {
  readonly target: typeof Tick.Type;
  readonly request: Option.Option<typeof DeliveryRequest.Type>;
  readonly receipt: Option.Option<typeof DeliveryReceipt.Type>;
  readonly failure: Option.Option<Cause.Cause<TickFailed>>;
}

const crashed = ({
  event,
}: {
  readonly event: {
    readonly error: { readonly cause: Cause.Cause<TickFailed> };
  };
}) => ({ failure: Option.some(event.error.cause) });

export const tickMachine = setupEffect({
  actors: { stagePage, nextFire, deliver, confirm, advance },
  schemas: { input: Tick, context: types<TickContext>() },
}).createMachine({
  context: ({ input }) => ({
    target: input,
    failure: Option.none(),
    request: Option.none(),
    receipt: Option.none(),
  }),
  initial: "readingAndStaging",
  output: ({ context }) => context.failure,
  states: {
    readingAndStaging: {
      invoke: {
        src: "stagePage",
        input: ({ context }) => context.target,
        onDone: {
          target: "readingPending",
          context: ({ event }) => ({
            failure: Option.map((failure: TickFailed) => Cause.fail(failure))(
              event.output
            ),
          }),
        },
        onError: { target: "failed", context: crashed },
      },
    },
    readingPending: {
      invoke: {
        src: "nextFire",
        input: ({ context }) => context.target,
        onDone: ({ event }) =>
          event.output === undefined
            ? { target: "advancing" }
            : {
                target: "sending",
                context: { request: Option.some(event.output.request) },
              },
        onError: { target: "failed", context: crashed },
      },
    },
    sending: {
      invoke: {
        src: "deliver",
        input: ({ context }) => context.request,
        onDone: {
          target: "confirming",
          context: ({ event }) => ({ receipt: Option.some(event.output) }),
        },
        onError: { target: "failed", context: crashed },
      },
    },
    confirming: {
      invoke: {
        src: "confirm",
        input: ({ context }) => ({
          ...context.target,
          request: context.request,
          receipt: context.receipt,
        }),
        onDone: { target: "readingPending" },
        onError: { target: "failed", context: crashed },
      },
    },
    advancing: {
      invoke: {
        src: "advance",
        input: ({ context }) => context.target,
        onDone: { target: "finished" },
        onError: { target: "failed", context: crashed },
      },
    },
    finished: { type: "final" },
    failed: { type: "final" },
  },
});

export const tickWatch = Effect.fn("Mailwatch.tickWatch")(function* tickWatch(
  id: string,
  account: string
) {
  const actor = yield* createEffectActor(tickMachine, {
    input: { id, account },
  });

  yield* watchActor("mailwatchTick", actor);

  const snapshot = yield* waitFor(
    actor,
    (state) => state.status === "done"
  ).pipe(
    Effect.mapError(
      (cause) => new TickFailed({ reason: "actor-failed", cause })
    )
  );

  const failure = snapshot.output ?? Option.none<Cause.Cause<TickFailed>>();

  if (Option.isSome(failure)) {
    yield* Effect.annotateCurrentSpan("outcome", "failed");

    return yield* Effect.failCause(failure.value);
  }

  return yield* Effect.annotateCurrentSpan("outcome", "finished");
}, Effect.scoped);

export const tickAll = Effect.fn("Mailwatch.tick")(function* tick() {
  const watches = yield* Watches;
  const { watches: entries } = yield* watches.get(roster);

  return yield* Effect.forEach(
    entries.filter(({ active }) => active),
    ({ watch }) =>
      Effect.forEach([...new Set(watch.sources)], (account) =>
        tickWatch(watch.id, account).pipe(Effect.result)
      )
  );
});
