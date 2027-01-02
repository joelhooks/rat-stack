import { Effect, Predicate, Record, Schema as S } from "effect";
import type { Scope } from "effect";

import {
  Approve,
  CreateDraft,
  Discard,
  EditDraft,
  HandOver,
  Prepare,
  RecordChecks,
  Restore,
  SetDestination,
  TakeBackApproval,
} from "./commands.ts";
import type { Host } from "./host.ts";
import { AgentApi, ReadApi } from "./model.ts";
import type { Ports } from "./ports.ts";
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
  MailValue,
  NoticeValue,
  RequestValue,
  TextValue,
} from "./values.ts";
import { resume, sweep, wake } from "./work.ts";

export type OpenPair<E = never, R = never> = (
  ports: Ports,
  now: Effect.Effect<number>
) => Effect.Effect<readonly [Host, Host], E, R | Scope.Scope>;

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

const fixture = Effect.fnUntraced(function* fixture<E, R>(
  open: OpenPair<E, R>
) {
  const sent = new Map<string, RequestValue>();
  const offers: RequestValue[] = [];
  const notices: NoticeValue[] = [];
  const cards: number[] = [];
  const lookups: string[] = [];

  const env = {
    time: 1_000_000,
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

  const now = Effect.sync(() => env.time);

  const accept = (request: RequestValue) => {
    const prior = sent.get(request.key);

    if (prior) {
      verify(same(prior, request), "key reused with different request");

      return;
    }

    verify(
      env.time >= request.due && env.time <= request.deadline,
      "offer outside window"
    );
    sent.set(request.key, structuredClone(request));
  };

  const ports: Ports = {
    approvers: (channel) =>
      Effect.succeed(
        env.listed && channel === person.channel ? [person.id] : []
      ),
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
        Effect.succeed(env.changed ? { ...mail, html: "New template" } : mail),
    },
    destination: () =>
      Effect.succeed({ destination: env.destination, count: env.count }),
    approval: {
      ask: (card) =>
        Effect.sync(() => {
          cards.push(card.revision);
        }),
      notify: (_id, _seq, notice) =>
        Effect.sync(() => {
          notices.push(notice);
        }),
    },
    sender: {
      lookup: (key) =>
        Effect.sync((): AnswerValue => {
          lookups.push(key);
          env.time += env.lookupDelay;

          if (env.silent) {
            return "silent";
          }

          return !env.stale && sent.has(key) ? "accepted" : "unknown";
        }),
      offer: (request) =>
        Effect.sync(() => {
          offers.push(structuredClone(request));

          if (env.refuse) {
            return "refused";
          }

          if (env.hold) {
            return "silent";
          }

          accept(request);

          return env.lost ? "silent" : "accepted";
        }),
    },
  };

  const [a, b] = yield* open(ports, now);
  const query = yield* a.read(reader);
  const read = query.GetDraft({ id });

  const start = Effect.gen(function* start() {
    yield* a.submit(writer, id, new CreateDraft({ text }), "create");
    yield* a.submit(app, id, new SetDestination({ destination }));
    yield* a.submit(writer, id, new Prepare({ version: 1 }));
  });

  const card = Effect.fnUntraced(function* card(due: number | null) {
    const { stage, revision, versions } = yield* read;

    if (!Predicate.isTagged(stage, "Ready")) {
      throw new Error(`Expected Ready, got ${stage._tag}`);
    }

    return new Approve({
      version: versions.length,
      revision,
      due,
      zone: "UTC",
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

    return {
      key,
      due,
      click,
      claim: new HandOver({ key }),
      undo: new TakeBackApproval({ key }),
    };
  });

  const lock = Effect.gen(function* lock() {
    yield* ready;
    yield* a.submit(person, id, yield* card(null));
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
    accept,
    offers,
    lookups,
    sent,
    notices,
    card,
    start,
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
        notices.some((n) => n.recipient === person.id && n.reason === reason),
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
      undo: b.submit(person, id, undo),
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
  let { due } = first;

  for (const step of steps) {
    if (step.action === "withdraw") {
      if (key === null) {
        continue;
      }

      yield* a.submit(person, id, new TakeBackApproval({ key }));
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
    yield* b.submit(person, id, yield* card(due));
    const { stage } = yield* read;

    if (!Predicate.isTagged(stage, "Approved")) {
      throw new Error("Missing current approval");
    }

    ({ key } = stage.approval);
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

const cases = {
  "projected read, edit and human approval": Effect.fnUntraced(
    function* projected({ a, b, ready, card, query, offers }) {
      yield* ready;
      const approver = yield* a.approval(person);
      const { version, revision, checksum, due, zone } = yield* card(null);
      yield* approver.Approve(id, { version, revision, checksum, due, zone });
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

      yield* Effect.flip(a.submit(who, id, undo));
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
    const click = yield* card(null);
    yield* Effect.flip(
      a.submit(person, id, { ...click, checksum: "different" })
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
    const click = yield* card(null);
    yield* race(a.submit(person, id, click), b.submit(person, id, click));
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
    yield* b.submit(person, id, undo);
    yield* Effect.flip(a.submit(person, id, click));
    yield* a.submit(person, id, yield* card(null));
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
    env.time += tolerance;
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
    read,
  }) {
    const { key, due, click } = yield* schedule;
    env.source = "changed";
    yield* sweep(a);
    verify(!offers.length, "early handover");
    env.time = due;
    yield* sweep(a);
    const r = only(offers);
    verify(
      env.reads === 1 &&
        r.mail.html === rendered(text).html &&
        r.mail.plain === text.body &&
        r.destination.reference === destination.reference &&
        r.version === click.version &&
        r.checksum === click.checksum &&
        r.due === due &&
        r.deadline === due + tolerance &&
        key === r.key &&
        lookups[0] === key,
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

    for (const field of ["list", "due", "actor"]) {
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
    const click = yield* card(null);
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

      yield* Effect.flip(a.submit(who, id, click));
      const api = yield* a.approval(who);
      const { checksum, version, revision, zone, due } = click;
      yield* Effect.flip(
        api.Approve(id, { checksum, version, revision, zone, due })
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
            n.recipient === person.id &&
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
    yield* a.submit(person, id, yield* card(null));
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
