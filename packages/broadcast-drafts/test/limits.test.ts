import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Predicate } from "effect";
import { TestClock } from "effect/testing";

import {
  Approve,
  CreateDraft,
  Prepare,
  SetDestination,
  TakeBackApproval,
} from "../src/commands.ts";
import { checkClock } from "../src/conformance.ts";
import { openHost } from "../src/host.ts";
import { memoryStorage } from "../src/memory.ts";
import type { Ports } from "../src/ports.ts";
import { Actor, CheckResult } from "../src/values.ts";
import { sweep, wake } from "../src/work.ts";

const writer = Actor.cases.Writer.make({ id: "writer" });

const app = Actor.cases.App.make({ id: "app" });

const person = (channel: string) =>
  Actor.cases.Person.make({ id: "reviewer", channel });

const target = { reference: "pool", name: "Pool", min: 1, max: 4 };

const pair = Effect.fnUntraced(function* pair(port: string) {
  const env = { now: 10, stuck: false };
  const blocked = yield* Deferred.make<boolean>();
  const offered = yield* Deferred.make<boolean>();
  const release = yield* Deferred.make<boolean>();

  const wait = Effect.uninterruptible(
    Effect.andThen(Deferred.succeed(blocked, true), Deferred.await(release))
  );

  const now = Effect.sync(() => env.now);
  const store = yield* memoryStorage(now);
  const calls: string[] = [];
  const deliveries: string[] = [];

  const delay = (name: string, draft: string) =>
    env.stuck && port === name && draft === "first" ? wait : Effect.void;

  const ports: Ports = {
    source: () => Effect.succeed(null),
    approvers: Effect.fnUntraced(function* approvers(channel) {
      if (env.stuck && port === "reentry" && channel === "first") {
        yield* Deferred.succeed(blocked, true);
        yield* store.transact(channel, "nested", () =>
          Effect.die(new Error("Nested lock escaped"))
        );
      }

      return ["reviewer"];
    }),
    checks: {
      prepare: Effect.fnUntraced(function* prepare(text) {
        calls.push(`prepare:${text.subject}`);
        yield* delay("prepare", text.subject);

        return CheckResult.cases.Passed.make({
          mail: { ...text, plain: "lake", html: "lake" },
          count: 2,
        });
      }),
      current: (mail) => Effect.as(delay("current", mail.subject), mail),
    },
    destination: (id) =>
      Effect.as(delay("destination", id), { destination: target, count: 2 }),
    approval: {
      ask: () => Effect.void,
      notify: Effect.fnUntraced(function* notify(id) {
        yield* delay("notify", id);
        deliveries.push(id);

        return "delivered" as const;
      }),
    },
    sender: {
      lookup: (key) =>
        Effect.as(
          delay("lookup", key.includes("first") ? "first" : "other"),
          "unknown" as const
        ),
      offer: Effect.fnUntraced(function* offer(request) {
        yield* delay("offer", request.mail.subject);
        calls.push(request.mail.subject);

        if (request.mail.subject === "other") {
          yield* Deferred.succeed(offered, true);
        }

        return "accepted" as const;
      }),
    },
  };

  const host = yield* openHost(store, ports);
  const other = yield* openHost(store, ports);
  const query = yield* other.read(writer);

  const setup = Effect.fnUntraced(function* setup(id: string) {
    yield* host.submit(
      writer,
      id,
      new CreateDraft({
        text: { subject: id, body: "lake", label: "report", preview: "lake" },
      })
    );
    yield* host.submit(app, id, new SetDestination({ destination: target }));
    yield* host.submit(writer, id, new Prepare({ version: 1 }));

    if (id === "first" && port === "prepare") {
      return;
    }

    yield* wake(other, id);
    const { stage, revision } = yield* query.GetDraft({ id });

    if (!Predicate.isTagged(stage, "Ready")) {
      throw new Error("Expected ready");
    }

    yield* host.submit(
      person(id),
      id,
      new Approve({
        version: 1,
        revision,
        due: 11,
        zone: "UTC",
        checksum: stage.prepared.checksum,
      }),
      "approve"
    );
  });

  yield* setup("first");
  yield* setup("other");
  env.now = 11;
  env.stuck = true;
  calls.length = 0;

  return {
    host,
    other,
    query,
    blocked,
    offered,
    release,
    calls,
    deliveries,
    env,
  };
});

for (const port of [
  "current",
  "destination",
  "lookup",
  "offer",
  "prepare",
  "reentry",
]) {
  it.effect(`a blocked ${port} leaves the other send independent`, () =>
    Effect.gen(function* independent() {
      const { host, query, blocked, offered, release, calls, deliveries } =
        yield* pair(port);

      const task = yield* Effect.forkChild(sweep(host));
      yield* Deferred.await(blocked);
      yield* Deferred.await(offered);
      expect(calls[0]).toBe("other");
      yield* TestClock.adjust(6000);
      const finished = task.pollUnsafe();
      yield* Deferred.succeed(release, true);
      expect(finished?._tag).toBe("Success");
      yield* Fiber.join(task);
      const { stage } = yield* query.GetDraft({ id: "first" });
      const locked = port === "lookup" || port === "offer";

      if (locked) {
        expect(stage._tag).toBe("HandingOver");
        expect(deliveries).toEqual(["first"]);
      } else if (port === "prepare") {
        expect(stage._tag).toBe("Preparing");
      } else {
        expect(stage._tag).toBe("Approved");
      }

      expect((yield* query.GetDraft({ id: "other" })).stage._tag).toBe(
        "HandedOver"
      );
    })
  );
}

it.effect(
  "a transaction can wait for the row beyond a single port budget",
  () =>
    Effect.gen(function* delayed() {
      const { host } = yield* pair("read");
      const started = yield* Deferred.make<boolean>();

      const slow = yield* openHost(
        {
          ...host.store,
          transact: (id, key, decide) =>
            Deferred.succeed(started, true).pipe(
              Effect.andThen(
                Effect.delay(host.store.transact(id, key, decide), 6000)
              )
            ),
        },
        host.ports
      );

      const task = yield* slow
        .submit(app, "first", new SetDestination({ destination: target }))
        .pipe(Effect.forkChild);

      yield* Deferred.await(started);
      yield* TestClock.adjust(6001);
      expect((yield* Fiber.join(task)).reply.phase).toBe("Approved");
    })
);

it.effect("one unreadable draft leaves the rest of a sweep running", () =>
  Effect.gen(function* unreadable() {
    const { host, calls } = yield* pair("read");
    const { store } = host;

    const results = yield* sweep({
      ...host,
      store: {
        ...store,
        read: (id) =>
          id === "first" ? Effect.die("unreadable") : store.read(id),
      },
    });

    expect(calls).toEqual(["other"]);
    expect(results.some(Exit.isFailure)).toBe(true);
  })
);

it.effect("notice delivery is independent across drafts", () =>
  Effect.gen(function* independentNotices() {
    const { host, query, blocked, release, deliveries } = yield* pair("notify");

    const withdraw = Effect.fnUntraced(function* withdraw(id: string) {
      const { stage } = yield* query.GetDraft({ id });

      if (!Predicate.isTagged(stage, "Approved")) {
        throw new Error("Expected approval");
      }

      return yield* host.submit(
        person(id),
        id,
        new TakeBackApproval({
          revision: stage.approval.revision,
          checksum: stage.approval.checksum,
        }),
        "undo"
      );
    });

    const task = yield* Effect.forkChild(withdraw("first"));
    yield* Deferred.await(blocked);
    yield* withdraw("other");
    yield* TestClock.adjust(6000);
    const finished = task.pollUnsafe();
    yield* Deferred.succeed(release, true);
    expect(finished?._tag).toBe("Success");
    expect((yield* Fiber.join(task)).reply.phase).toBe("Ready");
    expect(deliveries).toEqual(["other"]);
    expect((yield* host.store.pending).map((row) => row.id)).toEqual(["first"]);
  })
);

it.effect("clock probe rejects seconds and a session offset", () =>
  Effect.gen(function* clock() {
    const ms = 1_800_000_000_000;
    const trusted = Effect.succeed(ms);
    yield* checkClock({ now: trusted }, trusted);

    for (const wrong of [ms / 1000, ms + 28_800_000]) {
      expect(
        (yield* Effect.exit(
          checkClock({ now: Effect.succeed(wrong) }, trusted)
        ))._tag
      ).toBe("Failure");
    }
  })
);
