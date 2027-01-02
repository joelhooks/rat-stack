import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Predicate, Schema as S } from "effect";

import { Caller } from "./caller.ts";
import {
  Change,
  approvals,
  commands,
  DraftChanged,
  system,
  writes,
} from "./commands.ts";
import type { ChangeValue, CommandValue } from "./commands.ts";
import { Evidence } from "./evidence.ts";
import {
  Stage,
  checksum,
  Destination,
  initial,
  Key,
  problem,
  Refused,
  State,
  tolerance,
} from "./values.ts";
import type {
  ActorValue,
  ApprovalValue,
  NoticeValue,
  StateValue,
} from "./values.ts";

const equalDestination = S.toEquivalence(Destination);

const changed = (change: ChangeValue, notice: NoticeValue | null = null) =>
  new DraftChanged({ change, notice });

const notify = (
  { channel }: Pick<ApprovalValue, "channel">,
  reason: string,
  by: string
): NoticeValue => ({ channel, reason, by });

const refuse = (state: StateValue, reason: string) =>
  new Refused({ current: state.versions.length, reason });

export const permitted = (
  actor: ActorValue,
  listed: boolean | null,
  tag: string
) => {
  if (writes.some((name) => name === tag)) {
    return (
      Predicate.isTagged(actor, "Writer") || Predicate.isTagged(actor, "Person")
    );
  }

  if (approvals.some((name) => name === tag)) {
    return Predicate.isTagged(actor, "Person") && listed === true;
  }

  return (
    system.some((name) => name === tag) && Predicate.isTagged(actor, "App")
  );
};

const invalidate = (a: ApprovalValue, reason: string, by: string) =>
  changed(Change.cases.Released.make({ reason }), notify(a, reason, by));

const claim = Effect.fnUntraced(function* claim(
  id: string,
  a: ApprovalValue,
  now: number,
  actor: ActorValue
) {
  const { live, listed } = yield* Evidence;

  if (now <= a.deadline && listed !== true) {
    return invalidate(a, "Approver removed", actor.id);
  }

  const reason = yield* problem(id, a, live, now);

  return reason === null
    ? changed(Change.cases.Claimed.make({}))
    : invalidate(a, reason, actor.id);
});

interface Decision {
  readonly id: string;
  readonly state: StateValue;
  readonly cmd: CommandValue;
  readonly actor: ActorValue;
  readonly now: number;
  readonly key: string;
}

const record = Effect.fnUntraced(function* record({
  state,
  cmd,
  actor,
  now,
}: Decision) {
  const { stage } = state;

  if (Predicate.isTagged(stage, "HandingOver")) {
    const { request } = stage;

    if (!Predicate.isTagged(cmd, "RecordHandover") || cmd.key !== request.key) {
      return yield* refuse(
        state,
        "Locked for handover; reconcile by approval key"
      );
    }

    if (cmd.answer === "accepted") {
      return [changed(Change.cases.Accepted.make({}))];
    }

    if (cmd.answer === "refused") {
      return [invalidate(request, cmd.reason ?? "Sender refused", actor.id)];
    }

    if (
      cmd.answer === "unknown" &&
      cmd.lookupStarted !== null &&
      cmd.lookupStarted >= request.deadline + 300_000 &&
      cmd.lookupStarted <= now
    ) {
      return [
        invalidate(
          request,
          "Approval expired; sender has no request",
          actor.id
        ),
      ];
    }

    const reason =
      cmd.reason ?? "No definitive answer; reconcile by approval key";

    return stage.reasons.includes(reason)
      ? []
      : [
          changed(
            Change.cases.Waiting.make({ reason }),
            notify(request, reason, actor.id)
          ),
        ];
  }

  return yield* refuse(state, "Not handing over");
});

const review = Effect.fnUntraced(function* review({
  id,
  state,
  cmd,
  key,
}: Decision) {
  const { stage, destination } = state;

  if (
    Predicate.isTagged(cmd, "Prepare") &&
    Predicate.isTagged(stage, "Editing") &&
    destination
  ) {
    return [changed(Change.cases.Started.make({ attempt: key }))];
  }

  if (
    Predicate.isTagged(cmd, "RecordChecks") &&
    Predicate.isTagged(stage, "Preparing") &&
    cmd.attempt === stage.attempt &&
    destination
  ) {
    const { result } = cmd;

    if (Predicate.isTagged(result, "Failed")) {
      return [changed(Change.cases.Failed.make({ reasons: result.reasons }))];
    }

    const { mail, count } = result;

    return [
      changed(
        Change.cases.Checked.make({
          prepared: {
            mail,
            count,
            checksum: yield* checksum(id, mail, destination),
          },
        })
      ),
    ];
  }

  return yield* refuse(state, "Need current preparation and destination");
});

const scheduled = Effect.fnUntraced(function* scheduled(
  id: string,
  approval: ApprovalValue,
  now: number,
  stage: StateValue["stage"],
  actor: ActorValue
) {
  if (
    now <= approval.deadline &&
    (yield* Evidence).listed === null &&
    Predicate.isTagged(stage, "Approved")
  ) {
    const reason = "Approver list unavailable";

    return stage.reason === reason
      ? []
      : [
          changed(
            Change.cases.Waiting.make({ reason }),
            notify(approval, reason, actor.id)
          ),
        ];
  }

  return [yield* claim(id, approval, now, actor)];
});

const takeBack = Effect.fnUntraced(function* takeBack(
  state: StateValue,
  card: Pick<ApprovalValue, "revision" | "checksum">,
  actor: Pick<ApprovalValue, "channel"> & { readonly id: string },
  now: number
) {
  const { stage, revision } = state;

  if (
    !state.cards.some(
      (entry) =>
        entry.revision === card.revision && entry.checksum === card.checksum
    )
  ) {
    return yield* refuse(
      state,
      "This draft never had that card; check the draft."
    );
  }

  const retire = (reason: string) => [
    changed(
      Change.cases.Released.make({
        reason,
        withdrawal: { by: actor.id, at: now },
      }),
      notify(actor, reason, actor.id)
    ),
  ];

  if (
    Predicate.isTagged(stage, "Ready") &&
    card.revision === revision &&
    card.checksum === stage.prepared.checksum
  ) {
    return retire("Card taken back");
  }

  const active = "approval" in stage ? stage.approval : undefined;
  const pending = active ?? ("request" in stage ? stage.request : null);

  if (!pending || pending.revision > card.revision) {
    return [];
  }

  if (
    pending.revision !== card.revision ||
    pending.checksum !== card.checksum
  ) {
    return yield* refuse(
      state,
      "Card does not match; check the current approval"
    );
  }

  if (Predicate.isTagged(stage, "HandingOver")) {
    return yield* refuse(
      state,
      "Locked for handover; this mail may already be on its way"
    );
  }

  if (Predicate.isTagged(stage, "HandedOver")) {
    return yield* refuse(state, "Already handed over");
  }

  if (actor.channel !== pending.channel) {
    return yield* refuse(
      state,
      "Only the approving channel can take this approval back"
    );
  }

  return retire("Approval taken back");
});

const sign = Effect.fnUntraced(function* sign({
  id,
  state,
  cmd,
  key,
  actor,
  now,
}: Decision) {
  const { stage, revision } = state;
  const version = state.versions.length;

  const approval = Predicate.isTagged(stage, "Approved")
    ? stage.approval
    : null;

  if (
    Predicate.isTagged(cmd, "Approve") &&
    Predicate.isTagged(stage, "Ready") &&
    Predicate.isTagged(actor, "Person")
  ) {
    if (cmd.revision !== revision || cmd.checksum !== stage.prepared.checksum) {
      return yield* refuse(state, "Approval card changed; read it again");
    }

    const { due } = cmd;

    if (now > due + tolerance) {
      return yield* refuse(state, "This click is too old, open the card again");
    }

    if (!Number.isSafeInteger(due + tolerance)) {
      return yield* refuse(state, "Invalid deadline");
    }

    const signed: ApprovalValue = {
      revision,
      key,
      version,
      person: actor.id,
      channel: actor.channel,
      due,
      deadline: due + tolerance,
      zone: cmd.zone,
      checksum: cmd.checksum,
    };

    const event = changed(Change.cases.Signed.make({ approval: signed }));

    return due > now ? [event] : [event, yield* claim(id, signed, now, actor)];
  }

  if (
    Predicate.isTagged(cmd, "HandOver") &&
    approval?.key === cmd.key &&
    now >= approval.due
  ) {
    return yield* scheduled(id, approval, now, stage, actor);
  }

  return yield* refuse(
    state,
    `Cannot ${cmd._tag} in ${stage._tag}; check destination, time and revision`
  );
});

const modify = Effect.fnUntraced(function* modify(
  decision: Decision,
  source: string | null
) {
  const { state, cmd, actor } = decision;
  const { stage, destination } = state;

  const approval = Predicate.isTagged(stage, "Approved")
    ? stage.approval
    : null;

  if (
    Predicate.isTagged(cmd, "EditDraft") ||
    Predicate.isTagged(cmd, "Discard")
  ) {
    if (approval && cmd.endsApproval !== true) {
      return yield* refuse(state, "Set endsApproval: true to end approval");
    }

    const notice = approval
      ? notify(
          approval,
          `${cmd._tag}: nothing goes out without new approval`,
          actor.id
        )
      : null;

    return [
      changed(
        Predicate.isTagged(cmd, "Discard")
          ? Change.cases.Discarded.make({})
          : Change.cases.Written.make({ version: { text: cmd.text, source } }),
        notice
      ),
    ];
  }

  if (Predicate.isTagged(cmd, "SetDestination")) {
    if (destination && equalDestination(destination, cmd.destination)) {
      return [];
    }

    return [
      changed(
        Change.cases.Targeted.make({ destination: cmd.destination }),
        approval
          ? notify(approval, "Destination changed; approval ended", actor.id)
          : null
      ),
    ];
  }

  if (
    Predicate.isTagged(cmd, "Prepare") ||
    Predicate.isTagged(cmd, "RecordChecks")
  ) {
    return yield* review(decision);
  }

  return yield* sign(decision);
});

const decide = Effect.fn("BroadcastDraft.decide")(function* decide(
  state: StateValue,
  cmd: CommandValue,
  ctx: { readonly now: DateTime.Utc; readonly id: string }
) {
  const actor = yield* Caller;
  const evidence = yield* Evidence;
  const { stage, versions, revision } = state;
  const version = versions.length;
  const now = DateTime.toEpochMillis(ctx.now);

  const key = JSON.stringify(
    Predicate.isTagged(cmd, "Approve")
      ? [ctx.id, revision + 1, cmd.checksum]
      : [ctx.id, revision + 1]
  );

  if (!permitted(actor, evidence.listed, cmd._tag)) {
    return yield* refuse(state, "Not authorized");
  }

  if (
    Predicate.isTagged(cmd, "TakeBackApproval") &&
    Predicate.isTagged(actor, "Person")
  ) {
    return yield* takeBack(state, cmd, actor, now);
  }

  if ("version" in cmd && cmd.version !== version) {
    return yield* refuse(state, "Stale version; read the current version");
  }

  if (
    Predicate.isTagged(cmd, "CreateDraft") &&
    Predicate.isTagged(stage, "Empty")
  ) {
    return [
      changed(
        Change.cases.Written.make({
          version: { text: cmd.text, source: evidence.source },
        })
      ),
    ];
  }

  if (
    Predicate.isTagged(stage, "Empty") ||
    Predicate.isTagged(stage, "HandedOver")
  ) {
    return yield* refuse(state, "Draft missing or already handed over");
  }

  const decision = { id: ctx.id, state, cmd, key, actor, now };

  if (Predicate.isTagged(stage, "HandingOver")) {
    return yield* record(decision);
  }

  if (Predicate.isTagged(stage, "Discarded")) {
    if (Predicate.isTagged(cmd, "Restore")) {
      return [changed(Change.cases.Restored.make({}))];
    }

    return yield* refuse(state, "Restore this draft first");
  }

  return yield* modify(decision, evidence.source);
});

const advance = (next: StateValue, change: ChangeValue): StateValue => {
  const { stage, destination } = next;

  if (
    Predicate.isTagged(change, "Signed") &&
    Predicate.isTagged(stage, "Ready")
  ) {
    return {
      ...next,
      stage: Stage.cases.Approved.make({
        approval: change.approval,
        reason: null,
        prepared: stage.prepared,
      }),
    };
  }

  if (
    Predicate.isTagged(change, "Claimed") &&
    Predicate.isTagged(stage, "Approved") &&
    destination
  ) {
    return {
      ...next,
      stage: Stage.cases.HandingOver.make({
        count: stage.prepared.count,
        request: { ...stage.approval, mail: stage.prepared.mail, destination },
        reasons: [],
      }),
    };
  }

  if (Predicate.isTagged(change, "Released")) {
    if (
      Predicate.isTagged(stage, "Approved") ||
      Predicate.isTagged(stage, "Ready")
    ) {
      return {
        ...next,
        stage: Stage.cases.Ready.make({
          prepared: stage.prepared,
          reason: change.reason,
          withdrawal: change.withdrawal ?? null,
        }),
      };
    }

    if (Predicate.isTagged(stage, "HandingOver")) {
      return {
        ...next,
        stage: Stage.cases.Ready.make({
          prepared: {
            mail: stage.request.mail,
            checksum: stage.request.checksum,
            count: stage.count,
          },
          reason: change.reason,
          withdrawal: change.withdrawal ?? null,
        }),
      };
    }
  }

  if (
    Predicate.isTagged(change, "Waiting") &&
    (Predicate.isTagged(stage, "HandingOver") ||
      Predicate.isTagged(stage, "Approved"))
  ) {
    return {
      ...next,
      stage: Predicate.isTagged(stage, "HandingOver")
        ? { ...stage, reasons: [...stage.reasons, change.reason] }
        : { ...stage, reason: change.reason },
    };
  }

  if (
    Predicate.isTagged(change, "Accepted") &&
    Predicate.isTagged(stage, "HandingOver")
  ) {
    return {
      ...next,
      stage: Stage.cases.HandedOver.make({ request: stage.request }),
    };
  }

  if (Predicate.isTagged(change, "Discarded")) {
    return { ...next, stage: Stage.cases.Discarded.make({}) };
  }

  if (Predicate.isTagged(change, "Restored")) {
    return { ...next, stage: Stage.cases.Editing.make({ reasons: [] }) };
  }

  throw new Error("Invalid draft event order; check the event stream");
};

const applyChange = (
  state: StateValue,
  { change }: typeof DraftChanged.Type
): StateValue => {
  const next = { ...state, revision: state.revision + 1 };

  const editing: StateValue["stage"] = Stage.cases.Editing.make({
    reasons: [],
  });

  if (Predicate.isTagged(change, "Written")) {
    return {
      ...next,
      versions: [...state.versions, change.version],
      stage: editing,
    };
  }

  if (Predicate.isTagged(change, "Targeted")) {
    return { ...next, destination: change.destination, stage: editing };
  }

  if (Predicate.isTagged(change, "Started")) {
    return {
      ...next,
      stage: Stage.cases.Preparing.make({ attempt: change.attempt }),
    };
  }

  if (Predicate.isTagged(change, "Failed")) {
    return {
      ...next,
      stage: Stage.cases.Editing.make({ reasons: change.reasons }),
    };
  }

  if (Predicate.isTagged(change, "Checked")) {
    return {
      ...next,
      stage: Stage.cases.Ready.make({
        prepared: change.prepared,
        reason: null,
        withdrawal: null,
      }),
    };
  }

  return advance(next, change);
};

const evolve = (
  state: StateValue,
  event: typeof DraftChanged.Type
): StateValue => {
  const next = applyChange(state, event);

  if (!Predicate.isTagged(next.stage, "Ready")) {
    return next;
  }

  return {
    ...next,
    cards: [
      ...state.cards,
      { revision: next.revision, checksum: next.stage.prepared.checksum },
    ],
  };
};

const reply = ({ stage, revision, versions }: StateValue) => ({
  phase: stage._tag,
  revision,
  version: versions.length,
});

export class Draft extends Domain.Aggregate("BroadcastDraft", {
  id: Key,
  state: State,
  initial,
  commands,
  decide: {
    CreateDraft: decide,
    EditDraft: decide,
    Prepare: decide,
    Discard: decide,
    Restore: decide,
    SetDestination: decide,
    RecordChecks: decide,
    Approve: decide,
    TakeBackApproval: decide,
    HandOver: decide,
    RecordHandover: decide,
  },
  evolve: { DraftChanged: evolve },
  reply: {
    CreateDraft: reply,
    EditDraft: reply,
    Prepare: reply,
    Discard: reply,
    Restore: reply,
    SetDestination: reply,
    RecordChecks: reply,
    Approve: (state, events) => {
      const signed = events[0]?.change;

      if (!Predicate.isTagged(signed, "Signed")) {
        throw new Error("Missing approval event");
      }

      return { ...reply(state), due: signed.approval.due };
    },
    TakeBackApproval: (state, events) => {
      const { stage } = state;
      const stopped = "Nothing from this card will go out.";

      if (events.length > 0) {
        return { ...reply(state), message: "Taken back." };
      }

      if (
        Predicate.isTagged(stage, "Approved") ||
        Predicate.isTagged(stage, "HandingOver")
      ) {
        return {
          ...reply(state),
          message: `${stopped} A mail from a newer card is on its way.`,
        };
      }

      return {
        ...reply(state),
        message: Predicate.isTagged(stage, "HandedOver")
          ? `${stopped} A newer mail was handed over.`
          : stopped,
      };
    },
    HandOver: reply,
    RecordHandover: reply,
  },
}) {}
