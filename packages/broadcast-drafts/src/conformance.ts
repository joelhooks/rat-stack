import {
  Cause,
  Exit,
  Effect,
  Predicate,
  Record,
  Deferred,
  Fiber,
  Schema as S,
} from "effect";
import type { Scope } from "effect";

import {
  Approve,
  CreateDraft,
  Discard,
  EditDraft,
  HandOver,
  Prepare,
  RecordChecks,
  RecordHandover,
  Restore,
  SetDestination,
  TakeBackApproval,
} from "./commands.ts";
import type { Host } from "./host.ts";
import { AgentApi, ReadApi } from "./model.ts";
import type { Ports, Storage } from "./ports.ts";
import {
  Actor,
  CheckResult,
  Request,
  tolerance,
  Mail,
  Destination,
} from "./values.ts";
import type {
  AnswerValue,
  DestinationValue,
  MailValue,
  NoticeValue,
  RequestValue,
  TextValue,
  WithdrawalValue,
} from "./values.ts";
import { deliverNotices, resume, sweep, wake } from "./work.ts";

export { runSenderSuite } from "./sender-conformance.ts";

export type { OpenSender } from "./sender-conformance.ts";

export type OpenPair<E = never, R = never> = (
  ports: Ports,
  now: Effect.Effect<number>
) => Effect.Effect<readonly [Host, Host], E, R | Scope.Scope>;

export const checkClock = Effect.fn("BroadcastDrafts.conformance.clock")(
  function* checkClock(
    store: Pick<Storage, "now">,
    trusted: Effect.Effect<number>,
    maxSkewMs = 1000
  ) {
    const before = yield* trusted;
    const actual = yield* store.now;
    const after = yield* trusted;
    verify(
      Number.isSafeInteger(actual) &&
        before <= after &&
        actual >= before - maxSkewMs &&
        actual <= after + maxSkewMs,
      "clock outside trusted interval"
    );
  }
);

const reader = Actor.cases.Reader.make({ id: "observer" });

const writer = Actor.cases.Writer.make({ id: "editor" });

const person = Actor.cases.Person.make({ id: "reviewer", channel: "desk" });

const app = Actor.cases.App.make({ id: "worker" });

const text: TextValue = {
  subject: "Lake level",
  preview: "Field notes",
  body: "The lake rose.",
  label: "report",
};

const destination = {
  name: "Observers",
  reference: "station",
  min: 10,
  max: 20,
};

const rendered = (input: TextValue): MailValue => ({
  subject: input.subject,
  preview: input.preview,
  html: `<p>${input.body}</p>`,
  plain: input.body,
});

const same = S.toEquivalence(Request);

const takeBack = ({
  revision,
  checksum,
}: Pick<RequestValue, "revision" | "checksum">) =>
  new TakeBackApproval({ revision, checksum });

const id = "sample";

const edit = new EditDraft({
  version: 1,
  text: { ...text, body: "Revised" },
  endsApproval: true,
});

const verify = (ok: boolean, rule: string) => {
  if (!ok) {
    throw new Error(`Draft conformance failed: ${rule}`);
  }
};

const fail = (port: string) => Effect.die(new Error(`Unavailable: ${port}`));

interface Hooks {
  beforeList?: Effect.Effect<void>;
  inCheck?: Effect.Effect<void>;
  afterOffer?: Effect.Effect<void>;
}

const probe = S.TaggedStruct("Rejected", { rejection: S.String });

const fixture = Effect.fnUntraced(function* fixture<E, R>(
  open: OpenPair<E, R>
) {
  const sent = new Map<string, RequestValue>();
  const offers: RequestValue[] = [];

  const notices: (NoticeValue & { readonly recipients: readonly string[] })[] =
    [];

  const cards: number[] = [];
  const cardDrafts = new Set<string>();
  const targets: DestinationValue[] = [];
  const withdrawals: (WithdrawalValue | null)[] = [];
  const recipients: string[] = [];
  const delivered: number[] = [];
  const fallbacks: number[] = [];
  const faults = new Set<string>();
  const hooks: Hooks = {};
  const lookups: string[] = [];
  const deadlines: number[] = [];

  const env = {
    time: 1_000_123,
    senderLag: 0,
    others: false,
    listReads: 0,
    lastChannel: "",
    checks: 0,
    late: false,
    count: 15,
    listed: true,
    changed: false,
    fail: false,
    source: "source-1",
    reads: 0,
    lookupDelay: 0,
    stale: false,
    lost: false,
    hold: false,
    refuse: false,
    silent: false,
    destination,
  };

  const now = Effect.sync(() => {
    const { time } = env;

    if (env.late) {
      env.time += 1;
      env.late = false;
    }

    return time;
  });

  const accept = (request: RequestValue) => {
    const prior = sent.get(request.key);

    if (prior) {
      verify(same(prior, request), "key reused with different request");

      return;
    }

    verify(
      env.time - env.senderLag >= request.due &&
        env.time - env.senderLag <= request.deadline,
      "offer outside window"
    );
    sent.set(request.key, structuredClone(request));
  };

  const ports: Ports = {
    approvers: Effect.fnUntraced(function* approvers(channel) {
      env.listReads += 1;
      env.lastChannel = channel;

      if (hooks.beforeList) {
        yield* hooks.beforeList;
      }

      if (faults.has("list")) {
        return yield* fail("list");
      }

      return [
        ...(env.listed && (channel === person.channel || channel === "second")
          ? [person.id]
          : []),
        ...(env.others ? ["alternate"] : []),
      ];
    }),
    source: () =>
      Effect.sync(() => {
        env.reads += 1;

        return env.source;
      }),
    checks: {
      prepare: (input) =>
        Effect.succeed(
          env.fail
            ? CheckResult.cases.Failed.make({ reasons: ["Missing link"] })
            : CheckResult.cases.Passed.make({
                mail: rendered(input),
                count: env.count,
              })
        ),
      current: (mail) =>
        Effect.andThen(
          hooks.inCheck ?? Effect.void,
          Effect.suspend(() => {
            env.checks += 1;

            return faults.has("current")
              ? fail("current")
              : Effect.succeed(
                  env.changed
                    ? { ...mail, html: "New template" }
                    : {
                        ...mail,
                        subject: faults.has("subject") ? "Other" : mail.subject,
                        plain: faults.has("plain") ? "Other" : mail.plain,
                      }
                );
          })
        ),
    },
    destination: () =>
      faults.has("destination")
        ? fail("destination")
        : Effect.succeed({
            destination: env.destination,
            count: faults.has("invalid destination") ? -1 : env.count,
          }),
    approval: {
      ask: (card) =>
        Effect.sync(() => {
          if (faults.has("ask")) {
            throw new Error("Ask failed");
          }

          verify(
            card.prepared.count === 15 || card.prepared.count === env.count,
            "incorrect card count"
          );
          withdrawals.push(card.withdrawal);
          targets.push(card.destination);
          cards.push(card.revision);
          cardDrafts.add(card.id);
        }),
      notify: (draft, seq, notice) =>
        Effect.sync(() => {
          if (faults.has("notify") || faults.has(draft)) {
            throw new Error("Delivery failed");
          }

          if (faults.has("missing fallback")) {
            return "delivered" as const;
          }

          recipients.push(draft);
          notices.push(notice);
          delivered.push(seq);

          if (!notice.recipients.length) {
            fallbacks.push(seq);

            return "fallback" as const;
          }

          return "delivered" as const;
        }),
    },
    sender: {
      lookup: (key, deadline) =>
        Effect.sync((): AnswerValue => {
          verify(Number.isSafeInteger(deadline), "missing lookup deadline");

          if (faults.has("lookup")) {
            throw new Error("Lost lookup");
          }

          lookups.push(key);
          deadlines.push(deadline);
          env.time += env.lookupDelay;

          if (env.silent) {
            return "silent";
          }

          return !env.stale && sent.has(key) ? "accepted" : "unknown";
        }),
      offer: (request) =>
        Effect.sync((): Exclude<AnswerValue, "unknown"> => {
          if (faults.has("offer")) {
            throw new Error("Lost offer");
          }

          offers.push(structuredClone(request));

          if (env.refuse) {
            return "refused";
          }

          if (env.hold) {
            return "silent";
          }

          accept(request);

          return env.lost ? "silent" : "accepted";
        }).pipe(Effect.tap(() => hooks.afterOffer ?? Effect.void)),
    },
  };

  const [a, b] = yield* open(ports, now);
  const query = yield* a.read(reader);
  const read = query.GetDraft({ id });

  const prepare = Effect.fnUntraced(function* prepare(draft: string) {
    yield* a.submit(writer, draft, new CreateDraft({ text }), "create");
    yield* a.submit(app, draft, new SetDestination({ destination }));
    yield* a.submit(writer, draft, new Prepare({ version: 1 }));
  });

  const start = prepare(id);

  const card = Effect.fnUntraced(function* card(due: number = env.time) {
    const { stage, revision, versions } = yield* read;

    if (!Predicate.isTagged(stage, "Ready")) {
      throw new Error(`Expected Ready, got ${stage._tag}`);
    }

    return new Approve({
      version: versions.length,
      revision,
      due,
      zone: "Europe/Oslo",
      checksum: stage.prepared.checksum,
    });
  });

  const ready = Effect.gen(function* ready() {
    yield* start;
    yield* sweep(a);
    verify(cards.length === 1, "ready card missing");
  });

  const schedule = Effect.gen(function* schedule() {
    yield* ready;
    const due = env.time + 1000;
    const click = yield* card(due);
    yield* a.submit(person, id, click, "first");
    const { stage } = yield* read;

    if (!Predicate.isTagged(stage, "Approved")) {
      throw new Error("Missing approval");
    }

    const { key } = stage.approval;
    verify(
      stage.approval.zone === click.zone &&
        stage.approval.due === due &&
        key.includes(click.checksum),
      "approval key, zone or due changed"
    );

    return {
      key,
      due,
      click,
      claim: new HandOver({ key }),
      undo: takeBack(click),
    };
  });

  const lock = Effect.gen(function* lock() {
    yield* ready;
    yield* a.submit(person, id, yield* card(), "now");
    verify(
      Predicate.isTagged((yield* read).stage, "HandingOver"),
      "now was not claimed atomically"
    );
  });

  return {
    a,
    b,
    read,
    query,
    env,
    delivered,
    fallbacks,
    cards,
    cardDrafts,
    targets,
    withdrawals,
    recipients,
    faults,
    hooks,
    accept,
    offers,
    lookups,
    deadlines,
    sent,
    notices,
    card,
    start,
    prepare,
    ready,
    schedule,
    lock,
  };
});

type Fixture = Effect.Success<ReturnType<typeof fixture>>;

const race = Effect.fnUntraced(function* race(
  left: ReturnType<Host["submit"]>,
  right: ReturnType<Host["submit"]>
) {
  const results = yield* Effect.all(
    [Effect.result(left), Effect.result(right)],
    { concurrency: "unbounded" }
  );

  verify(
    results.filter((result) => Predicate.isTagged(result, "Success")).length ===
      1,
    "expected exactly one winner"
  );
});

const only = (offers: readonly RequestValue[]) => {
  const [first] = offers;

  if (!first || offers.length !== 1) {
    throw new Error("Expected one offer");
  }

  return first;
};

const invalid = (reason: string, change: (f: Fixture) => void) =>
  Effect.fnUntraced(function* checkInvalid(f: Fixture) {
    const { a, env, read, offers, notices, schedule } = f;
    const { due } = yield* schedule;
    env.time = due;
    change(f);
    yield* sweep(a);
    const { stage } = yield* read;
    verify(
      !offers.length &&
        Predicate.isTagged(stage, "Ready") &&
        stage.reason === reason &&
        notices.some(
          (n) => n.recipients.includes(person.id) && n.reason === reason
        ),
      reason
    );
  });

const collision = (other: "edit" | "undo" | "claim") =>
  Effect.fnUntraced(function* contend({
    a,
    b,
    read,
    offers,
    schedule,
    env,
  }: Fixture) {
    const { due, claim, undo, key } = yield* schedule;
    env.time = due;

    const rival = {
      edit: b.submit(writer, id, edit),
      undo: b.submit(person, id, undo, "withdraw"),
      claim: b.submit(app, id, claim),
    }[other];

    yield* race(a.submit(app, id, claim), rival);
    const locked = Predicate.isTagged((yield* read).stage, "HandingOver");
    yield* resume(b, id);
    verify(
      locked ? only(offers).key === key : other !== "claim" && !offers.length,
      "claim race"
    );
  });

export const History = S.Array(
  S.Struct({
    action: S.Literals(["edit", "withdraw", "retarget"]),
    approve: S.Boolean,
    delay: S.Natural.check(S.isLessThanOrEqualTo(5000)),
  })
).check(S.isMaxLength(8));

const sameMail = S.toEquivalence(Mail);

const sameTarget = S.toEquivalence(Destination);

const history = Effect.fnUntraced(function* history(
  { a, b, offers, schedule, env, card, read }: Fixture,
  steps: typeof History.Type
) {
  const first = yield* schedule;
  let version = 1;
  let draft = text;
  let key: string | null = first.key;
  let { undo } = first;
  let { due } = first;

  for (const step of steps) {
    if (step.action === "withdraw") {
      if (key === null) {
        continue;
      }

      yield* a.submit(person, id, undo, `withdraw-${key}`);
    } else if (step.action === "edit") {
      draft = { ...text, body: `Revision ${version + 1}` };
      yield* b.submit(
        writer,
        id,
        new EditDraft({ version, text: draft, endsApproval: true })
      );
      version += 1;
    } else {
      env.destination = {
        ...destination,
        reference: `${env.destination.reference}-new`,
      };
      yield* a.submit(
        app,
        id,
        new SetDestination({ destination: env.destination })
      );
    }

    key = null;

    if (!step.approve) {
      continue;
    }

    if (step.action !== "withdraw") {
      yield* a.submit(writer, id, new Prepare({ version }));
      yield* wake(b, id);
    }

    due = env.time + step.delay + 1;
    yield* b.submit(
      person,
      id,
      yield* card(due),
      `approve-${(yield* read).revision}`
    );
    const { stage } = yield* read;

    if (!Predicate.isTagged(stage, "Approved")) {
      throw new Error("Missing current approval");
    }

    ({ key } = stage.approval);
    undo = takeBack(stage.approval);
  }

  env.time = due - 1;
  yield* sweep(a);
  verify(offers.length === 0, "offered early");
  env.time = due;
  yield* sweep(b);

  if (key === null) {
    verify(offers.length === 0, "offered without approval");

    return;
  }

  const request = only(offers);
  verify(
    request.key === key &&
      request.due === due &&
      request.version === version &&
      sameMail(request.mail, rendered(draft)) &&
      sameTarget(request.destination, env.destination),
    "handover differs from last click"
  );
});

export const runHistory = Effect.fn("BroadcastDrafts.conformance.history")(
  function* runHistory<E, R>(open: OpenPair<E, R>, steps: typeof History.Type) {
    yield* history(yield* fixture(open), steps);
  },
  Effect.scoped
);

const senderDown = (port: string) =>
  Effect.fnUntraced(function* down({
    a,
    b,
    lock,
    faults,
    notices,
    read,
  }: Fixture) {
    yield* lock;
    faults.add(port);
    yield* sweep(a);
    yield* sweep(b);
    verify(
      Predicate.isTagged((yield* read).stage, "HandingOver") &&
        notices.length === 1,
      "sender failure did not alarm"
    );
  });

const cases = {
  "last millisecond checks the live mail before a claim": Effect.fnUntraced(
    function* boundary({ a, env, ready, card, offers }) {
      yield* ready;
      const click = yield* card();
      env.time += tolerance;
      const result = yield* a.submit(person, id, click, "last");
      verify(result.reply.phase === "HandingOver", "inclusive click deadline");
      yield* sweep(a);
      verify(offers.length === 1, "inclusive offer deadline");
    }
  ),
  "approval at the deadline still needs checks": Effect.fnUntraced(
    function* lastClaim({ env, a, schedule, read }) {
      const { due, claim } = yield* schedule;
      env.time = due + tolerance;
      yield* a.submit(app, id, claim);
      verify(
        Predicate.isTagged((yield* read).stage, "HandingOver"),
        "unchecked deadline claim"
      );
    }
  ),
  "another listed person can retire a scheduled card": Effect.fnUntraced(
    function* alternate({ a, schedule, env, notices }) {
      const { undo } = yield* schedule;
      env.others = true;
      yield* a.submit({ ...person, id: "alternate" }, id, undo, "withdraw");
      verify(
        notices.length === 1 && notices[0]?.by === "alternate",
        "wrong person on withdrawal"
      );
    }
  ),
  "old click preserves the card and replays its refusal": Effect.fnUntraced(
    function* oldClick({ a, b, ready, env, read, card, targets }) {
      yield* ready;
      const click = yield* card();
      verify(
        targets[0] !== undefined && sameTarget(targets[0], destination),
        "wrong card destination"
      );
      yield* Effect.flip(a.submit(person, id, { ...click, due: null }, "null"));
      env.time += tolerance + 1;
      const late = yield* Effect.flip(a.submit(person, id, click, "late"));
      verify(
        late.reason.includes("too old") &&
          (yield* read).revision === click.revision,
        "late click consumed card"
      );
      const fresh = { ...click, due: env.time };
      const answer = yield* b.submit(person, id, fresh, "fresh");
      verify(
        answer.reply.phase === "HandingOver" &&
          "due" in answer.reply &&
          answer.reply.due === env.time,
        "missing click time"
      );
      const replay = yield* Effect.flip(b.submit(person, id, click, "late"));
      verify(replay.reason === late.reason, "late refusal not stored");
    }
  ),
  "take back before click and protect a newer card": Effect.fnUntraced(
    function* beforeClick({
      a,
      b,
      ready,
      env,
      card,
      read,
      notices,
      offers,
      withdrawals,
    }) {
      yield* ready;
      const click = yield* card(env.time + 1);
      const undo = takeBack(click);
      const other = { ...person, channel: "second" };
      const answer = yield* a.submit(other, id, undo, "cancel");
      verify(
        answer.reply.phase === "Ready" &&
          answer.reply.revision === click.revision + 1 &&
          notices[0]?.by === person.id &&
          notices[0]?.channel === "second" &&
          env.lastChannel === "second" &&
          withdrawals[0] === null &&
          withdrawals[1]?.by === other.id &&
          withdrawals[1].at === env.time,
        "current card not taken back"
      );
      yield* Effect.flip(b.submit(person, id, click, "late"));
      const stale = yield* b.submit(person, id, undo, "stale");
      verify(
        "message" in stale.reply &&
          stale.reply.message === "Nothing from this card will go out.",
        "stale card"
      );
      const fresh = yield* card(click.due);
      const approved = yield* a.submit(person, id, fresh, "fresh");
      verify(
        "due" in approved.reply &&
          approved.reply.due === click.due &&
          approved.reply.phase === "Approved",
        "scheduled time missing"
      );

      const newer = Effect.fnUntraced(function* newer(commandId: string) {
        const result = yield* a.submit(person, id, undo, commandId);
        verify(
          "message" in result.reply &&
            result.reply.message.includes("newer card"),
          "newer mail hidden"
        );
      });

      yield* newer("approved");
      env.time = click.due;
      const { stage } = yield* read;

      if (!Predicate.isTagged(stage, "Approved")) {
        throw new Error("Expected scheduled mail");
      }

      yield* b.submit(app, id, new HandOver({ key: stage.approval.key }));
      yield* newer("locked");
      verify(
        (yield* Effect.flip(
          a.submit(person, id, takeBack(fresh), "stop")
        )).reason.includes("Locked"),
        "claimed mail reported stopped"
      );
      yield* sweep(a);
      const older = yield* a.submit(person, id, undo, "delivered");
      verify(
        "message" in older.reply &&
          older.reply.message.includes("newer mail was handed over"),
        "newer handover hidden"
      );
      verify(
        (yield* Effect.flip(
          a.submit(person, id, takeBack(fresh), "again")
        )).reason.includes("handed over") &&
          offers.length === 1 &&
          notices.length === 1,
        "handed over mail reported stopped"
      );
    }
  ),
  "unknown click outcome during list outage": Effect.fnUntraced(
    function* unknownClick({ a, b, card, ready, faults, env }) {
      yield* ready;
      const click = yield* card(env.time + 10);
      faults.add("list");
      verify(
        (yield* Effect.flip(
          a.submit(person, id, click, "click")
        )).reason.includes("try again"),
        "first click outage"
      );
      faults.clear();
      yield* b.submit(person, id, click, "click");
      faults.add("list");
      verify(
        (yield* Effect.flip(
          a.submit(person, id, click, "click")
        )).reason.includes("may already count"),
        "unclear replay"
      );
      faults.clear();
      env.listed = false;
      yield* Effect.flip(a.submit(person, id, click, "click"));
    }
  ),
  "offer rechecks the approving channel": Effect.fnUntraced(function* channel({
    a,
    ready,
    card,
    env,
    offers,
  }) {
    yield* ready;
    yield* a.submit(
      { ...person, channel: "second" },
      id,
      yield* card(),
      "sign"
    );
    env.lastChannel = "";
    yield* resume(a, id);
    verify(
      env.lastChannel === "second" && offers.length === 1,
      "wrong offer channel"
    );
  }),
  "locked checks notify once per reason": Effect.fnUntraced(
    function* alternating({ a, lock, notices, offers, faults }) {
      yield* lock;

      for (const fault of [
        "current",
        "invalid destination",
        "current",
        "destination",
      ]) {
        faults.clear();
        faults.add(fault);
        verify(
          (yield* sweep(a)).every(Exit.isSuccess),
          "unusable destination failed sweep"
        );
      }

      verify(
        offers.length === 0 &&
          notices.length === 2 &&
          notices[0]?.reason === "Mail check unavailable" &&
          notices[1]?.reason === "Destination unavailable",
        "lost or repeated check failure"
      );
    }
  ),
  "missing fallback stays pending": Effect.fnUntraced(
    function* missingFallback({ a, b, env, schedule, faults, fallbacks }) {
      const { due } = yield* schedule;
      env.listed = false;
      env.time = due;
      faults.add("missing fallback");
      verify(
        (yield* sweep(a)).some(Exit.isFailure) &&
          (yield* b.store.pending).length > 0,
        "missing fallback acknowledged"
      );
      faults.clear();
      yield* sweep(b);
      verify(fallbacks.length === 1, "fallback not retried");
    }
  ),
  "same notice sequence on byte-distinct draft IDs": Effect.fnUntraced(
    function* twoNotices({ a, b, prepare, faults, query, recipients }) {
      const ids = ["Lake", "lake", "Lake "];

      for (const name of ids) {
        yield* prepare(name);
      }

      yield* sweep(a);
      faults.add("notify");

      for (const name of ids) {
        const { stage, revision } = yield* query.GetDraft({ id: name });

        if (!Predicate.isTagged(stage, "Ready")) {
          throw new Error("Expected ready");
        }

        yield* a.submit(
          person,
          name,
          new TakeBackApproval({ revision, checksum: stage.prepared.checksum }),
          "stop"
        );
      }

      const rows = yield* b.store.pending;
      verify(
        rows.length === ids.length &&
          rows.every(
            (row) => row.event.envelope.seq === rows[0]?.event.envelope.seq
          ),
        "overlapping notices lost"
      );
      faults.clear();
      yield* deliverNotices(a, "Lake");
      const pending = yield* b.store.pending;
      verify(
        pending.length === 2 &&
          pending.some((row) => row.id === "Lake ") &&
          pending.some((row) => row.id === "lake"),
        "acknowledged another draft"
      );
      yield* deliverNotices(b);
      verify(
        recipients.length === ids.length &&
          ids.every((name) => recipients.includes(name)),
        "notice lost"
      );
    }
  ),
  "sweep beyond one batch": Effect.fnUntraced(function* batch({
    a,
    prepare,
    query,
    cardDrafts,
  }) {
    const ids = Array.from({ length: 51 }, (_, i) => `draft-${i}`);

    for (const name of ids) {
      yield* prepare(name);
    }

    yield* sweep(a);

    for (const name of ids) {
      verify(
        Predicate.isTagged(
          (yield* query.GetDraft({ id: name })).stage,
          "Ready"
        ),
        "preparation starved"
      );
      verify(cardDrafts.has(name), "card lost at a shared revision");
    }
  }),
  "withdrawal during a slow claim": Effect.fnUntraced(function* slowClaim({
    a,
    b,
    schedule,
    hooks,
    env,
    offers,
  }) {
    const { claim, undo, due } = yield* schedule;
    env.time = due;
    const checking = yield* Deferred.make<boolean>();
    hooks.inCheck = Deferred.succeed(checking, true).pipe(
      Effect.asVoid,
      Effect.andThen(Effect.delay(Effect.void, 120))
    );

    const task = yield* a
      .submit(app, id, claim)
      .pipe(
        Effect.result,
        Effect.ensuring(Deferred.succeed(checking, false)),
        Effect.forkChild
      );

    verify(
      yield* Deferred.await(checking),
      "claim ended before reaching the live check"
    );

    const withdrawal = yield* Effect.result(
      b.submit(person, id, undo, "during")
    );

    const result = yield* Fiber.join(task);
    delete hooks.inCheck;
    yield* sweep(a);
    verify(
      Predicate.isTagged(withdrawal, "Success")
        ? offers.length === 0
        : Predicate.isTagged(result, "Success") && offers.length === 1,
      "withdrawn mail offered"
    );
  }),
  "refused claim fails the sweep": Effect.fnUntraced(function* refusedClaim({
    a,
    schedule,
    env,
    read,
  }) {
    const { due } = yield* schedule;
    env.time = due;

    const exits = yield* sweep({
      ...a,
      submit: (actor, draft, raw, commandId) =>
        Effect.suspend(() => {
          env.time = due - 1;

          return a.submit(actor, draft, raw, commandId);
        }),
    });

    verify(
      exits.some(Exit.isFailure) &&
        Predicate.isTagged((yield* read).stage, "Approved"),
      "refused claim hidden"
    );
  }),
  "late acceptance after release fails the sweep": Effect.fnUntraced(
    function* lateAcceptance({ a, b, lock, hooks, env, read, sent }) {
      yield* lock;
      const { stage } = yield* read;

      if (!Predicate.isTagged(stage, "HandingOver")) {
        throw new Error("Expected claim");
      }

      const { key } = stage.request;
      hooks.afterOffer = b
        .submit(
          app,
          id,
          new RecordHandover({
            key,
            lookupStarted: env.time,
            answer: "refused",
          })
        )
        .pipe(Effect.orDie, Effect.asVoid);
      const exits = yield* sweep(a);
      verify(
        sent.has(key) &&
          Predicate.isTagged((yield* read).stage, "Ready") &&
          exits.some(Exit.isFailure),
        "late acceptance hidden"
      );
    }
  ),
  "same destination and competing sweeps": Effect.fnUntraced(
    function* competing({ a, b, schedule, env, offers }) {
      const { due } = yield* schedule;
      yield* b.submit(app, id, new SetDestination({ destination }));
      env.time = due;

      const passes = yield* Effect.all([sweep(a), sweep(b)], {
        concurrency: 2,
      });

      verify(
        offers.length > 0 && passes.flat().every(Exit.isSuccess),
        "rival worker failed or approval lost"
      );
    }
  ),

  "reads require a valid caller": Effect.fnUntraced(function* reads({
    a,
    ready,
  }) {
    yield* ready;
    const api = yield* a.read({ ...reader, id: "" });
    verify(
      Exit.isFailure(yield* Effect.exit(api.GetDraft({ id }))),
      "missing caller on draft"
    );
    verify(
      Exit.isFailure(yield* Effect.exit(api.GetVersion({ id, version: 1 }))),
      "missing caller on version"
    );
    verify(
      Exit.isFailure(yield* Effect.exit(api.ListDrafts({}))),
      "missing caller on list"
    );
  }),
  "unknown cards never promise a stop": Effect.fnUntraced(function* unknown({
    a,
    b,
    ready,
    card,
    read,
    query,
    prepare,
    env,
    notices,
  }) {
    yield* ready;
    const click = yield* card(env.time + 1000);
    const undo = takeBack(click);

    const refuseUnknown = Effect.fnUntraced(function* refuseUnknown(
      name: string,
      revision: number,
      checksum: string,
      key: string
    ) {
      const refusal = yield* Effect.flip(
        b.submit(
          person,
          name,
          new TakeBackApproval({ revision, checksum }),
          key
        )
      );

      verify(
        refusal.reason === "This draft never had that card; check the draft.",
        "unknown card reassured"
      );
    });

    yield* refuseUnknown("absent", undo.revision, undo.checksum, "missing");
    yield* refuseUnknown(id, undo.revision + 1, undo.checksum, "future");
    yield* refuseUnknown(id, undo.revision, "wrong", "wrong");
    yield* prepare("other");
    yield* sweep(b);
    const other = yield* query.GetDraft({ id: "other" });
    verify(
      other.revision === click.revision &&
        Predicate.isTagged(other.stage, "Ready"),
      "expected same revision"
    );
    yield* a.submit(person, id, click, "right");
    yield* refuseUnknown("other", undo.revision, undo.checksum, "misdirected");
    yield* Effect.flip(b.submit(person, "other", click, "foreign"));
    const original = yield* read;
    verify(
      original.revision === click.revision + 1 &&
        Predicate.isTagged(original.stage, "Approved") &&
        (yield* query.GetDraft({ id: "other" })).revision === other.revision &&
        notices.length === 0,
      "foreign card changed a draft"
    );
  }),
  "discard stops a scheduled mail without a list": Effect.fnUntraced(
    function* withoutList({ a, b, schedule, env, faults, read, offers }) {
      const { undo, due } = yield* schedule;
      faults.add("list");
      const { reason } = yield* Effect.flip(a.submit(person, id, undo, "stop"));
      verify(
        reason.includes("not stopped") &&
          reason.includes("Try again") &&
          reason.includes("discard") &&
          Predicate.isTagged((yield* read).stage, "Approved"),
        "list outage hid the way to stop"
      );
      yield* b.submit(
        person,
        id,
        new Discard({ version: 1, endsApproval: true })
      );
      faults.clear();
      env.time = due;
      yield* sweep(a);
      verify(
        Predicate.isTagged((yield* read).stage, "Discarded") && !offers.length,
        "discard needed list"
      );
    }
  ),
  "stale keys and early claims": Effect.fnUntraced(function* keys({
    a,
    b,
    read,
    env,
    ready,
    card,
  }) {
    yield* ready;
    const old = takeBack(yield* card());
    yield* a.submit(person, id, old, "retire");
    const due = env.time + 1000;
    const click = yield* card(due);
    const undo = takeBack(click);
    yield* a.submit(person, id, click, "approve");
    const { stage } = yield* read;

    if (!Predicate.isTagged(stage, "Approved")) {
      throw new Error("Expected approval");
    }

    const claim = new HandOver({ key: stage.approval.key });
    yield* Effect.flip(a.submit(app, id, claim));
    const stale = yield* a.submit(person, id, old, "withdraw-old");
    verify(stale.reply.phase === "Approved", "stale withdrawal");
    yield* Effect.flip(
      a.submit({ ...person, channel: "second" }, id, undo, "other-channel")
    );
    env.time = due;
    yield* Effect.flip(b.submit(app, id, { ...claim, key: "older" }));
    yield* b.submit(app, id, claim);
    yield* Effect.flip(
      a.submit(
        app,
        id,
        new RecordHandover({
          key: "older",
          answer: "refused",
          lookupStarted: null,
        })
      )
    );
    env.time += tolerance + 300_000;
    yield* b.submit(
      app,
      id,
      new RecordHandover({
        key: claim.key,
        answer: "unknown",
        lookupStarted: env.time + 1,
      })
    );
    verify(
      Predicate.isTagged((yield* read).stage, "HandingOver"),
      "future lookup released lock"
    );
  }),
  "stale preparation for same text": Effect.fnUntraced(function* attempt({
    a,
    b,
    read,
    start,
  }) {
    yield* start;
    const { stage } = yield* read;

    if (!Predicate.isTagged(stage, "Preparing")) {
      throw new Error("Expected preparation");
    }

    const old = new RecordChecks({
      version: 1,
      attempt: stage.attempt,
      result: CheckResult.cases.Failed.make({ reasons: ["expired"] }),
    });

    yield* a.submit(app, id, old);
    yield* b.submit(writer, id, new Prepare({ version: 1 }));
    yield* Effect.flip(a.submit(app, id, old));
    verify(
      Predicate.isTagged((yield* read).stage, "Preparing"),
      "stale checks counted"
    );
  }),
  "removed before claim": Effect.fnUntraced(function* revoked({
    schedule,
    env,
    b,
    read,
    notices,
    offers,
  }) {
    const { due } = yield* schedule;
    env.time = due;
    env.listed = false;
    env.others = true;
    yield* sweep(b);
    verify(
      !offers.length &&
        Predicate.isTagged((yield* read).stage, "Ready") &&
        notices.length === 1 &&
        notices[0]?.reason === "Approver removed" &&
        notices[0].recipients.join(",") === "alternate" &&
        notices[0].channel === person.channel,
      "revoked before claim"
    );
  }),
  "removed after claim": Effect.fnUntraced(function* revokedLocked({
    lock,
    a,
    b,
    env,
    notices,
    offers,
    fallbacks,
    read,
  }) {
    yield* lock;
    env.listed = false;
    yield* sweep(a);
    yield* sweep(b);
    verify(
      !offers.length &&
        Predicate.isTagged((yield* read).stage, "HandingOver") &&
        notices.length === 1 &&
        fallbacks.length === 1 &&
        !(yield* b.store.pending).length,
      "locked revocation or fallback"
    );
  }),
  "recover list outage": Effect.fnUntraced(function* recoverList({
    schedule,
    a,
    b,
    env,
    faults,
    notices,
    fallbacks,
    read,
    offers,
  }) {
    const { due } = yield* schedule;
    env.time = due;
    faults.add("list");
    yield* sweep(a);
    yield* sweep(b);
    verify(
      Predicate.isTagged((yield* read).stage, "Approved") &&
        notices.length === 1 &&
        fallbacks.length === 1 &&
        !offers.length,
      "list outage consumed approval or missing fallback"
    );
    faults.clear();
    yield* sweep(a);
    verify(
      offers.length === 1 &&
        Predicate.isTagged((yield* read).stage, "HandedOver"),
      "no recovery"
    );
  }),
  "expired with every check down": Effect.fnUntraced(function* expired({
    a,
    b,
    env,
    faults,
    schedule,
    read,
    fallbacks,
    offers,
  }) {
    const { due, claim } = yield* schedule;
    env.time = due;
    faults.add("list");
    faults.add("current");
    faults.add("destination");
    yield* sweep(a);
    env.time += tolerance + 1;
    const before = env.listReads;
    faults.add("notify");
    yield* b.submit(app, id, claim);
    const { stage } = yield* read;
    verify(
      Predicate.isTagged(stage, "Ready") &&
        stage.reason === "Approval expired" &&
        env.checks === 0 &&
        env.listReads === before + 1 &&
        !offers.length,
      "expiry depended on checks"
    );
    faults.delete("notify");
    yield* sweep(a);
    verify(fallbacks.length === 2, "missing expiry fallback");
  }),
  "discard during outage": Effect.fnUntraced(function* discardOffline({
    a,
    env,
    faults,
    schedule,
    read,
  }) {
    yield* schedule;
    faults.add("list");
    const before = env.listReads;
    yield* a.submit(
      person,
      id,
      new Discard({ version: 1, endsApproval: true })
    );
    verify(
      Predicate.isTagged((yield* read).stage, "Discarded") &&
        env.listReads === before + 1,
      "discard required list outside delivery"
    );
    verify(
      (yield* a.store.history(id)).length === (yield* read).revision,
      "discard lost history"
    );
    yield* a.submit(writer, id, new CreateDraft({ text }), "create");
  }),
  "slow clock acceptance after expiry": Effect.fnUntraced(function* lag({
    a,
    b,
    env,
    lock,
    offers,
    accept,
    read,
  }) {
    yield* lock;
    env.time += tolerance - 500;
    env.hold = true;
    yield* resume(a, id);
    env.time += 2500;
    yield* resume(b, id);
    verify(
      Predicate.isTagged((yield* read).stage, "HandingOver"),
      "premature release"
    );
    env.senderLag = 2000;
    accept(only(offers));
    yield* resume(a, id);
    verify(
      Predicate.isTagged((yield* read).stage, "HandedOver"),
      "lost slow acceptance"
    );
  }),
  "last instant and latest lock": Effect.fnUntraced(function* finalChecks({
    a,
    env,
    lock,
    hooks,
    offers,
  }) {
    yield* lock;
    env.time += tolerance;
    hooks.beforeList = Effect.sync(() => {
      env.late = true;
    });
    yield* resume(a, id);
    verify(!offers.length, "late offer");
  }),
  "replaced lock": Effect.fnUntraced(function* changedLock({
    a,
    b,
    card,
    lock,
    hooks,
    offers,
    read,
  }) {
    yield* lock;
    const { stage } = yield* read;

    if (!Predicate.isTagged(stage, "HandingOver")) {
      throw new Error("Missing lock");
    }

    hooks.beforeList = Effect.suspend(() => {
      delete hooks.beforeList;

      return Effect.gen(function* replace() {
        yield* b.submit(
          app,
          id,
          new RecordHandover({
            answer: "refused",
            key: stage.request.key,
            lookupStarted: null,
          })
        );
        yield* b.submit(person, id, yield* card(), "replace");
      }).pipe(Effect.orDie);
    });
    yield* resume(a, id);
    verify(
      !offers.length && Predicate.isTagged((yield* read).stage, "HandingOver"),
      "obsolete lock offered"
    );
  }),
  "sender lookup defect": senderDown("lookup"),
  "sender offer defect": senderDown("offer"),
  "changed lower bound": invalid("Mail or destination changed", ({ env }) => {
    env.destination = { ...destination, min: 1 };
  }),
  "changed upper bound": invalid("Mail or destination changed", ({ env }) => {
    env.destination = { ...destination, max: 40_000 };
  }),
  "changed target name": invalid("Mail or destination changed", ({ env }) => {
    env.destination = { ...destination, name: "New" };
  }),
  "changed plain": invalid("Mail or destination changed", ({ faults }) => {
    faults.add("plain");
  }),
  "changed subject": invalid("Mail or destination changed", ({ faults }) => {
    faults.add("subject");
  }),
  "commands respect caller roles": Effect.fnUntraced(function* roles({
    a,
    ready,
    card,
  }) {
    yield* ready;
    const click = yield* card();

    const actorCases = [
      reader,
      writer,
      person,
      app,
      Actor.cases.Person.make({ ...person, id: "unlisted" }),
    ];

    const matrix = [
      [new CreateDraft({ text }), "write"],
      [edit, "write"],
      [new Prepare({ version: 1 }), "write"],
      [new Discard({ version: 1 }), "write"],
      [new Restore({ version: 1 }), "write"],
      [click, "approve"],
      [takeBack(click), "approve"],
      [new SetDestination({ destination }), "app"],
      [
        new RecordChecks({
          attempt: "old",
          version: 1,
          result: CheckResult.cases.Failed.make({ reasons: ["invalid"] }),
        }),
        "app",
      ],
      [new HandOver({ key: "old" }), "app"],
      [
        new RecordHandover({
          key: "old",
          answer: "refused",
          lookupStarted: null,
        }),
        "app",
      ],
    ] as const;

    for (const [command, role] of matrix) {
      for (const who of actorCases) {
        const allowed = {
          write:
            Predicate.isTagged(who, "Person") ||
            Predicate.isTagged(who, "Writer"),
          approve: who === person,
          app: who === app,
        }[role];

        const attempt = yield* Effect.result(
          a.submit(who, `roles-${command._tag}-${who.id}`, command, "try")
        );

        const refused =
          Predicate.isTagged(attempt, "Failure") &&
          attempt.failure.reason === "Not authorized";

        verify(refused !== allowed, `${command._tag} role ${who._tag}`);
      }
    }
  }),
  "strict projected inputs": Effect.fnUntraced(function* projected({
    a,
    ready,
    card,
    query,
  }) {
    yield* ready;
    const agent = yield* a.agent(writer);
    const approval = yield* a.approval(person);
    const worker = yield* a.app(app);
    const { version, revision, due, checksum, zone } = yield* card();
    const field = "misspelledOption73";
    const extra = { [field]: true };

    const trials: (() => Effect.Effect<unknown, object>)[] = [
      () => agent.CreateDraft("new", { text, ...extra }),
      () => agent.EditDraft(id, { version, text, ...extra }),
      () => agent.Prepare(id, { version, ...extra }),
      () =>
        approval.Approve(
          id,
          { version, revision, due, checksum, zone, ...extra },
          { commandId: "invalid" }
        ),
      () => worker.SetDestination(id, { destination, ...extra }),
      () =>
        worker.SetDestination(id, {
          destination: { ...destination, ...extra },
        }),
      () =>
        worker.RecordChecks(id, {
          version,
          attempt: "check",
          result: {
            ...CheckResult.cases.Passed.make({
              count: 15,
              mail: rendered(text),
            }),
            mail: { ...rendered(text), ...extra },
          },
        }),
      () => query.GetDraft({ id, ...extra }),
      () => query.GetVersion({ id, version, ...extra }),
      () => query.ListDrafts(extra),
    ];

    for (const [index, trial] of trials.entries()) {
      const result = yield* Effect.suspend(trial).pipe(
        Effect.as(""),
        Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause)))
      );

      verify(result.includes(field), `projected field was not named: ${index}`);
    }
  }),
  "command id required and real zone": Effect.fnUntraced(function* required({
    a,
    ready,
    card,
    read,
  }) {
    yield* ready;
    const click = yield* card(2_000_000);
    yield* Effect.flip(a.submit(person, id, click));
    const { version, revision, due, checksum, zone } = click;
    const api = yield* a.approval(person);

    const missing = yield* Effect.exit(
      api.Approve(id, { version, revision, due, checksum, zone })
    );

    verify(Exit.isFailure(missing), "approval without id");
    yield* Effect.flip(
      a.submit(person, id, { ...click, zone: "banana" }, "bad-zone")
    );
    yield* a.submit(person, id, click, "sign");
    const { stage } = yield* read;

    if (!Predicate.isTagged(stage, "Approved")) {
      throw new Error("Expected approval");
    }

    yield* Effect.flip(a.submit(person, id, takeBack(stage.approval)));
    verify(
      Exit.isFailure(
        yield* Effect.exit(
          api.TakeBackApproval(id, {
            revision: click.revision,
            checksum: click.checksum,
          })
        )
      ),
      "withdrawal without id"
    );
  }),
  "exact large text and case sensitive ids": Effect.fnUntraced(function* large({
    a,
    b,
  }) {
    const rich = {
      ...text,
      subject: "Blåbær 🫐",
      body: 'Été\r\n"雨" 🌧️\n'.repeat(9000),
    };

    const largeDraft = new CreateDraft({ text: rich });
    yield* Effect.flip(a.submit(writer, "Lake", largeDraft, ""));
    yield* a.submit(writer, "Lake", largeDraft, "Write");
    yield* b.submit(writer, "Lake", largeDraft, "Write");
    yield* b.submit(writer, "LakeW", new CreateDraft({ text }), "rite");
    yield* b.submit(writer, "lake", new CreateDraft({ text }), "Write");
    yield* b.submit(writer, "Lake", edit, "Write ");
    yield* a.submit(
      writer,
      "Lake",
      new EditDraft({ text, version: 2 }),
      "write"
    );
    const remote = yield* b.read(reader);

    const { text: saved } = yield* remote.GetVersion({
      id: "Lake",
      version: 1,
    });

    verify(
      saved.body === rich.body &&
        saved.subject === rich.subject &&
        (yield* remote.GetDraft({ id: "lake" })).versions.length === 1,
      "text or id changed"
    );
  }),
  "one command id on two drafts": Effect.fnUntraced(function* shared({
    a,
    b,
    schedule,
    query,
    env,
    offers,
  }) {
    const { due } = yield* schedule;
    const other = "other";
    yield* a.submit(writer, other, new CreateDraft({ text }), "other-create");
    yield* a.submit(app, other, new SetDestination({ destination }));
    yield* a.submit(writer, other, new Prepare({ version: 1 }));
    yield* wake(b, other);
    const { stage, revision } = yield* query.GetDraft({ id: other });

    if (!Predicate.isTagged(stage, "Ready")) {
      throw new Error("Other draft not ready");
    }

    yield* b.submit(
      person,
      other,
      new Approve({
        version: 1,
        checksum: stage.prepared.checksum,
        revision,
        due,
        zone: "UTC",
      }),
      "other-click"
    );

    for (const target of [id, other]) {
      yield* a.submit(
        writer,
        target,
        new Discard({ version: 1, endsApproval: true }),
        "discard-both"
      );
      verify(
        Predicate.isTagged(
          (yield* query.GetDraft({ id: target })).stage,
          "Discarded"
        ),
        "discard replayed across drafts"
      );
    }

    env.time = due;
    yield* sweep(b);
    verify(!offers.length, "discarded mail offered");
  }),
  "concurrent creates": Effect.fnUntraced(function* create({ a, b }) {
    yield* race(
      a.submit(writer, id, new CreateDraft({ text }), "left"),
      b.submit(writer, id, new CreateDraft({ text: edit.text }), "right")
    );
  }),
  "receipt identity and refusals": Effect.fnUntraced(function* receipts({
    a,
    b,
    read,
  }) {
    const create = new CreateDraft({ text });
    yield* Effect.flip(a.submit(writer, id, edit, "early"));
    yield* b.submit(writer, id, create, "created");
    yield* Effect.flip(a.submit(person, id, create, "created"));
    yield* Effect.flip(b.submit(writer, id, edit, "early"));
    verify((yield* read).versions.length === 1, "refusal was not stored");
  }),
  "database time inside lock": Effect.fnUntraced(function* clock({ a, env }) {
    yield* a.store.transact(
      id,
      "probe",
      Effect.fnUntraced(function* transaction() {
        env.time += 9999;
        const now = yield* a.store.now;
        verify(now === env.time, "time sampled before lock");

        return probe.make({ rejection: "clock probe" });
      })
    );
  }),
  "ordered two event commit": Effect.fnUntraced(function* order({
    a,
    b,
    ready,
    card,
    env,
    faults,
    notices,
  }) {
    yield* ready;
    env.count = 21;
    faults.add("notify");
    const answer = yield* a.submit(person, id, yield* card(), "now");
    verify(answer.reply.phase === "Ready", "immediate rejection phase");
    const events = yield* b.store.history(id);
    const pending = yield* b.store.pending;
    verify(
      events.length === 6 &&
        events.every((event, i) => event.envelope.seq === i + 1),
      "lost or reordered event"
    );
    verify(
      pending.length > 0 && pending.at(-1)?.event.envelope.seq === 6,
      "notice lost"
    );
    faults.clear();
    yield* deliverNotices(b);
    verify(notices.length === 1, "lost rejection notice");
  }),
  "failed notice and independent acknowledgement": Effect.fnUntraced(
    function* outbox({ a, b, schedule, card, cards, env, faults, delivered }) {
      const { undo } = yield* schedule;
      faults.add("notify");
      const answer = yield* a.submit(person, id, undo, "undo");
      verify(answer.reply.phase === "Ready", "failed notify changed answer");
      env.count = 3;
      yield* b.submit(person, id, yield* card(), "instant");
      yield* b.submit(person, id, yield* card(), "again");
      const pending = yield* a.store.pending;
      verify(
        pending.map((row) => row.event.envelope.seq).join(",") === "6,7,8,9,10",
        "unordered or lost pending events"
      );
      yield* b.store.acknowledge(id, 7);
      verify(
        (yield* a.store.pending)
          .map((row) => row.event.envelope.seq)
          .join(",") === "6,8,9,10",
        "acknowledgement lost other rows"
      );
      faults.clear();
      yield* deliverNotices(b);
      verify(delivered.join(",") === "6,8,10", "lost notice on retry");
      verify(cards.join(",") === "4,10", "obsolete release sent a card");
    }
  ),
  "outdated card and failed ask": Effect.fnUntraced(function* staleCard({
    a,
    b,
    start,
    cards,
    faults,
  }) {
    yield* start;
    faults.add("ask");
    yield* wake(a, id);
    verify((yield* b.store.pending).length === 1, "failed ask lost");
    yield* b.submit(writer, id, edit);
    faults.clear();
    yield* a.submit(writer, id, new Prepare({ version: 2 }));
    yield* wake(b, id);
    verify(cards.length === 1 && cards[0] === 7, "outdated card delivered");
  }),
  "projected read, edit and human approval": Effect.fnUntraced(
    function* projected({ a, b, ready, card, query, offers }) {
      yield* ready;
      const approver = yield* a.approval(person);
      const { version, revision, checksum, due, zone } = yield* card();
      yield* approver.Approve(
        id,
        { version, revision, checksum, due, zone },
        { commandId: "approve" }
      );
      yield* sweep(b);
      const old = yield* query.GetVersion({ id, version });
      const editor = yield* b.agent(writer);
      yield* editor.CreateDraft("copy", { text: old.text });
      const ids = yield* query.ListDrafts({});
      const copy = yield* editor.GetDraft({ id: "copy" });
      verify(
        ids.includes("copy") &&
          ids.includes(id) &&
          Predicate.isTagged(copy.stage, "Editing") &&
          copy.versions.length === 1 &&
          only(offers).checksum === checksum,
        "copy is independent"
      );
    }
  ),
  "last approval wins": (f: Fixture) =>
    history(f, [
      { action: "withdraw", approve: true, delay: 100 },
      { action: "edit", approve: false, delay: 0 },
      { action: "retarget", approve: true, delay: 50 },
    ]),
  "no offer after revocation": (f: Fixture) =>
    history(f, [
      { action: "edit", approve: true, delay: 10 },
      { action: "withdraw", approve: false, delay: 0 },
    ]),
  "no unsafe retry": Effect.fnUntraced(function* retryChecks({
    a,
    lock,
    offers,
    read,
    env,
    notices,
  }) {
    yield* lock;
    env.count = 9;
    yield* sweep(a);
    verify(
      !offers.length &&
        Predicate.isTagged((yield* read).stage, "HandingOver") &&
        notices.some((n) => n.reason === "Too few recipients"),
      "retry skipped audience"
    );
    env.count = 10;
    env.changed = true;
    yield* sweep(a);
    verify(
      !offers.length &&
        notices.some((n) => n.reason === "Mail or destination changed"),
      "retry skipped template"
    );
    env.changed = false;
    env.time += tolerance;
    yield* sweep(a);
    verify(offers.length === 1, "inclusive deadline or count");
  }),
  "withdrawal needs a listed person": Effect.fnUntraced(function* withdraw({
    a,
    schedule,
    env,
    read,
  }) {
    const { undo } = yield* schedule;

    for (const who of [
      reader,
      writer,
      app,
      Actor.cases.Person.make({ id: "other", channel: person.channel }),
      person,
    ]) {
      if (who === person) {
        env.listed = false;
      }

      yield* Effect.flip(a.submit(who, id, undo, "denied"));
    }

    verify(
      Predicate.isTagged((yield* read).stage, "Approved"),
      "unlisted withdrawal"
    );
  }),
  "checksum binds click": Effect.fnUntraced(function* mismatch({
    a,
    card,
    ready,
    read,
  }) {
    yield* ready;
    const click = yield* card();
    yield* Effect.flip(
      a.submit(person, id, { ...click, checksum: "different" }, "wrong")
    );
    verify(
      Predicate.isTagged((yield* read).stage, "Ready"),
      "accepted wrong checksum"
    );
  }),
  "two claims": collision("claim"),
  "edit races claim": collision("edit"),
  "withdrawal races claim": collision("undo"),
  "two clicks": Effect.fnUntraced(function* clicks({
    a,
    b,
    ready,
    card,
    sent,
    offers,
  }) {
    yield* ready;
    const click = yield* card();
    yield* race(
      a.submit(person, id, click, "left"),
      b.submit(person, id, click, "right")
    );
    yield* sweep(a);
    yield* sweep(b);
    verify(offers.length === 1 && sent.size === 1, "two clicks");
  }),
  "fresh key after take-back": Effect.fnUntraced(function* reapprove({
    a,
    b,
    schedule,
    card,
    offers,
    sent,
  }) {
    const { key, undo, click } = yield* schedule;
    yield* b.submit(person, id, undo, "withdraw");
    yield* Effect.flip(a.submit(person, id, click, "stale"));
    yield* a.submit(person, id, yield* card(), "now");
    yield* sweep(b);
    verify(only(offers).key !== key && sent.size === 1, "new approval key");
  }),
  "lost response and stale lookup": Effect.fnUntraced(function* retry({
    a,
    b,
    lock,
    env,
    sent,
    offers,
    read,
  }) {
    yield* lock;
    env.lost = true;
    yield* resume(a, id);
    verify(
      Predicate.isTagged((yield* read).stage, "HandingOver"),
      "silent reply unlocked"
    );
    env.lost = false;
    env.stale = true;
    yield* resume(b, id);
    verify(
      sent.size === 1 &&
        offers.length === 2 &&
        Predicate.isTagged((yield* read).stage, "HandedOver"),
      "retry changed key"
    );
  }),
  "in flight through unknown": Effect.fnUntraced(function* flight({
    a,
    b,
    lock,
    env,
    accept,
    sent,
    offers,
    read,
  }) {
    yield* lock;
    env.hold = true;
    yield* resume(a, id);
    const delayed = only(offers);
    yield* resume(b, id);
    yield* Effect.flip(a.submit(writer, id, edit));
    accept(delayed);
    env.hold = false;
    yield* resume(b, id);
    verify(
      sent.size === 1 &&
        offers.every((r) => same(delayed, r)) &&
        Predicate.isTagged((yield* read).stage, "HandedOver"),
      "late arrival"
    );
  }),
  "lookup start not finish": Effect.fnUntraced(function* crossing({
    a,
    b,
    lock,
    env,
    offers,
    read,
  }) {
    yield* lock;
    env.time += tolerance + 299_999;
    env.lookupDelay = 1;
    yield* resume(a, id);
    verify(
      Predicate.isTagged((yield* read).stage, "HandingOver") && !offers.length,
      "lookup began before expiry"
    );
    yield* resume(b, id);
    verify(
      Predicate.isTagged((yield* read).stage, "Ready"),
      "post-expiry unknown"
    );
  }),
  "crash until hours later": Effect.fnUntraced(function* crash({
    b,
    lock,
    env,
    offers,
    read,
    notices,
  }) {
    yield* lock;
    env.time += 7_200_000;
    env.silent = true;
    yield* sweep(b);
    verify(
      Predicate.isTagged((yield* read).stage, "HandingOver") &&
        notices.length > 0,
      "stuck without alarm"
    );
    env.silent = false;
    yield* sweep(b);
    verify(
      !offers.length && Predicate.isTagged((yield* read).stage, "Ready"),
      "expired retry"
    );
  }),
  "late claim": invalid("Approval expired", ({ env }) => {
    env.time += tolerance + 1;
  }),
  "small audience": invalid("Too few recipients", ({ env }) => {
    env.count = 9;
  }),
  "large audience": invalid("Too many recipients", ({ env }) => {
    env.count = 21;
  }),
  "changed template": invalid("Mail or destination changed", ({ env }) => {
    env.changed = true;
  }),
  "changed target": invalid("Mail or destination changed", ({ env }) => {
    env.destination = { ...destination, reference: "other" };
  }),
  "no source reread": Effect.fnUntraced(function* stored({
    a,
    env,
    schedule,
    offers,
    lookups,
    deadlines,
    read,
  }) {
    const { key, due, click } = yield* schedule;
    const { reads } = env;
    env.source = "changed";
    yield* sweep(a);
    verify(!offers.length, "early handover");
    env.time = due;
    yield* sweep(a);
    const r = only(offers);
    verify(
      env.reads === reads &&
        reads > 0 &&
        r.mail.html === rendered(text).html &&
        r.mail.plain === text.body &&
        r.destination.reference === destination.reference &&
        r.version === click.version &&
        r.checksum === click.checksum &&
        r.due === due &&
        r.deadline === due + tolerance &&
        key === r.key &&
        lookups[0] === key &&
        deadlines[0] === r.deadline,
      "approved snapshot"
    );
    verify((yield* read).versions[0]?.source === "source-1", "source link");
    yield* Effect.flip(a.submit(writer, id, edit));
  }),
  "delta events": Effect.fnUntraced(function* deltas({ a, ready }) {
    yield* ready;
    yield* a.submit(writer, id, edit);
    const events = yield* a.store.history(id);
    const changes = events.map((e) => JSON.stringify(e.event));
    verify(
      changes.length === 5 &&
        !changes.some(
          (s) => s.includes('"versions"') || s.includes('"stage"')
        ) &&
        changes.at(-1)?.includes(text.body) === false,
      "event contains snapshot"
    );
  }),
  "strict raw input and receipt": Effect.fnUntraced(function* inputs({
    a,
    b,
    read,
  }) {
    const create = new CreateDraft({ text });

    for (const field of ["list", "due", "actor", "otherField91"]) {
      const nested = yield* Effect.flip(
        a.submit(writer, id, { ...create, text: { ...text, [field]: "extra" } })
      );

      const outer = yield* Effect.flip(
        a.submit(writer, id, { ...create, [field]: "extra" })
      );

      verify(
        nested.reason.includes(field) && outer.reason.includes(field),
        `name unexpected ${field}`
      );
    }

    yield* a.submit(writer, id, create, "same");
    yield* b.submit(
      writer,
      id,
      new CreateDraft({
        text: {
          label: text.label,
          body: text.body,
          preview: text.preview,
          subject: text.subject,
        },
      }),
      "same"
    );
    yield* Effect.flip(
      b.submit(
        writer,
        id,
        new CreateDraft({ text: { ...text, subject: "Changed" } }),
        "same"
      )
    );
    yield* Effect.flip(b.submit(writer, id, edit, "same"));
    verify((yield* read).versions.length === 1, "receipt replay");
  }),
  "authority and empty list": Effect.fnUntraced(function* authority({
    a,
    ready,
    env,
    card,
  }) {
    yield* ready;
    const click = yield* card();
    const agent = yield* a.agent(writer);

    for (const api of [ReadApi, AgentApi]) {
      verify(
        api.commands.every(
          (c) => !["Approve", "TakeBackApproval"].includes(c.tag)
        ),
        "agent projection contains approval"
      );
    }

    verify(
      !("Approve" in agent) && !("TakeBackApproval" in agent),
      "agent client contains approval"
    );

    for (const who of [
      reader,
      writer,
      app,
      Actor.cases.Person.make({ id: "other", channel: person.channel }),
      Actor.cases.Person.make({ id: person.id, channel: "other" }),
      person,
    ]) {
      if (who === person) {
        env.listed = false;
      }

      yield* Effect.flip(a.submit(who, id, click, "denied"));
      const api = yield* a.approval(who);
      const { checksum, version, revision, zone, due } = click;
      yield* Effect.flip(
        api.Approve(
          id,
          { checksum, version, revision, zone, due },
          { commandId: "denied-api" }
        )
      );
    }

    yield* Effect.flip(a.submit(reader, id, edit));
    yield* Effect.flip(a.submit(app, id, edit));
    yield* Effect.flip(
      a.submit(writer, id, new SetDestination({ destination }))
    );
  }),
  "explicit edit and immutable history": Effect.fnUntraced(
    function* immutableHistory({ a, b, schedule, query, notices }) {
      yield* schedule;
      const change = new EditDraft({ version: 1, text });
      const refusal = yield* Effect.flip(a.submit(writer, id, change));
      verify(refusal.reason.includes("endsApproval"), "explain edit");
      yield* b.submit(writer, id, edit);

      verify(
        notices.some(
          (n) =>
            n.by === writer.id &&
            n.recipients.includes(person.id) &&
            n.reason.includes("new approval")
        ),
        "edit notice"
      );
      const stale = yield* Effect.flip(a.submit(writer, id, change));
      verify(
        stale.current === 2 &&
          (yield* query.GetVersion({ id, version: 1 })).text.body === text.body,
        "version conflict"
      );
    }
  ),
  "discard restore and late checks": Effect.fnUntraced(function* restore({
    a,
    env,
    schedule,
    read,
    notices,
  }) {
    yield* schedule;
    yield* Effect.flip(a.submit(writer, id, new Discard({ version: 1 })));
    yield* a.submit(
      writer,
      id,
      new Discard({ version: 1, endsApproval: true })
    );

    verify(
      notices.some((n) => n.by === writer.id),
      "discard notice"
    );
    yield* a.submit(writer, id, new Restore({ version: 1 }));
    yield* a.submit(writer, id, new Prepare({ version: 1 }));
    env.fail = true;
    yield* wake(a, id);
    const failed = (yield* read).stage;
    verify(
      Predicate.isTagged(failed, "Editing") && failed.reasons.length > 0,
      "failed checks"
    );
    yield* a.submit(writer, id, new Prepare({ version: 1 }));
    const { stage } = yield* read;

    if (!Predicate.isTagged(stage, "Preparing")) {
      throw new Error("not checking");
    }

    yield* a.submit(writer, id, edit);
    yield* Effect.flip(
      a.submit(
        app,
        id,
        new RecordChecks({
          attempt: stage.attempt,
          version: 1,
          result: CheckResult.cases.Passed.make({
            mail: rendered(text),
            count: 15,
          }),
        })
      )
    );
    verify(
      Predicate.isTagged((yield* read).stage, "Editing"),
      "stale checks won"
    );
  }),
  "refusal consumes approval": Effect.fnUntraced(function* refusal({
    a,
    env,
    lock,
    read,
    notices,
    card,
    offers,
    sent,
  }) {
    yield* lock;
    env.refuse = true;
    yield* sweep(a);
    verify(
      Predicate.isTagged((yield* read).stage, "Ready") && notices.length > 0,
      "refused"
    );
    env.refuse = false;
    yield* a.submit(person, id, yield* card(), "again");
    yield* sweep(a);
    verify(
      offers[0]?.key !== offers[1]?.key && sent.size === 1,
      "refused key reused"
    );
  }),
  "destination invalidates": Effect.fnUntraced(function* retarget({
    a,
    env,
    read,
    schedule,
    offers,
    notices,
  }) {
    const { due } = yield* schedule;
    env.time = due;
    yield* a.submit(
      app,
      id,
      new SetDestination({ destination: { ...destination, max: 30 } })
    );
    yield* sweep(a);
    verify(
      !offers.length &&
        notices.length > 0 &&
        Predicate.isTagged((yield* read).stage, "Editing"),
      "target change"
    );
  }),
} satisfies Record<
  string,
  (f: Fixture) => Effect.Effect<void, unknown, Scope.Scope>
>;

export const caseNames = Record.keys(cases);

export const runCase = Effect.fn("BroadcastDrafts.conformance.case")(
  function* runCase<E, R>(open: OpenPair<E, R>, name: keyof typeof cases) {
    const f = yield* fixture(open);
    yield* cases[name](f);
  },
  Effect.scoped
);

export const runSuite = Effect.fn("BroadcastDrafts.conformance")(
  function* runSuite<E, R>(open: OpenPair<E, R>) {
    const results = [];

    for (const name of caseNames) {
      yield* runCase(open, name);
      results.push(name);
    }

    return results;
  }
);
