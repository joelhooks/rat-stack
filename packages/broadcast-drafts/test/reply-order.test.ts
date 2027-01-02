import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Predicate, Schema as S } from "effect";
import { TestClock } from "effect/testing";

import {
  Approve,
  CreateDraft,
  DraftChanged,
  Prepare,
  SetDestination,
} from "../src/commands.ts";
import { openHost } from "../src/host.ts";
import { memoryStorage } from "../src/memory.ts";
import type { Ports, Storage } from "../src/ports.ts";
import { Actor, CheckResult } from "../src/values.ts";
import type { RequestValue } from "../src/values.ts";
import { sweep, wake } from "../src/work.ts";

const writer = Actor.cases.Writer.make({ id: "writer" });

const app = Actor.cases.App.make({ id: "app" });

const person = Actor.cases.Person.make({ id: "reviewer", channel: "desk" });

const destination = { name: "Pool", reference: "pool", min: 1, max: 4 };

const mail = {
  subject: "Lake",
  preview: "Forecast",
  html: "<p>Rain</p>",
  plain: "Rain",
};

const decode = S.decodeUnknownSync(DraftChanged);

const ready = Effect.fnUntraced(function* ready() {
  const env = { now: 10, changed: false };
  const store = yield* memoryStorage(Effect.sync(() => env.now));
  const offers: RequestValue[] = [];

  const ports: Ports = {
    source: () => Effect.succeed(null),
    approvers: () => Effect.succeed([person.id]),
    checks: {
      prepare: () =>
        Effect.succeed(CheckResult.cases.Passed.make({ mail, count: 2 })),
      current: (stored) =>
        Effect.succeed(env.changed ? { ...stored, html: "New" } : stored),
    },
    destination: () => Effect.succeed({ destination, count: 2 }),
    approval: {
      ask: () => Effect.void,
      notify: () => Effect.succeed("delivered"),
    },
    sender: {
      lookup: () => Effect.succeed("unknown"),
      offer: (request) =>
        Effect.sync(() => {
          offers.push(request);

          return "accepted" as const;
        }),
    },
  };

  const host = yield* openHost(store, ports);
  const read = yield* host.read(writer);
  const draft = read.GetDraft({ id: "lake" });
  yield* host.submit(
    writer,
    "lake",
    new CreateDraft({
      text: {
        subject: mail.subject,
        preview: mail.preview,
        body: mail.plain,
        label: "Forecast",
      },
    })
  );
  yield* host.submit(app, "lake", new SetDestination({ destination }));
  yield* host.submit(writer, "lake", new Prepare({ version: 1 }));
  yield* wake(host, "lake");
  const { stage, revision } = yield* draft;

  if (!Predicate.isTagged(stage, "Ready")) {
    throw new Error("Expected ready draft");
  }

  const { checksum } = stage.prepared;

  const click = (due: number) =>
    new Approve({ version: 1, revision, checksum, due, zone: "UTC" });

  const changes = store
    .history("lake")
    .pipe(
      Effect.map((rows) =>
        rows.slice(revision).map((row) => decode(row.event).change._tag)
      )
    );

  return {
    store,
    host,
    ports,
    draft,
    revision,
    click,
    env,
    offers,
    changes,
    checksum,
  };
});

it.effect(
  "a destination change during notice delivery commits before the earlier approval reply",
  () =>
    Effect.gen(function* duringNotice() {
      const {
        store,
        host,
        ports,
        draft,
        revision,
        click,
        env,
        offers,
        changes,
      } = yield* ready();

      env.changed = true;
      const next = { ...destination, reference: "shore" };
      const order: string[] = [];

      const caller = yield* openHost(store, {
        ...ports,
        approvers: Effect.fnUntraced(function* list() {
          if ((yield* store.read("lake")).version === revision + 2) {
            order.push("notice");
            yield* host
              .submit(app, "lake", new SetDestination({ destination: next }))
              .pipe(Effect.orDie);
            order.push("destination");
          }

          return [person.id];
        }),
      });

      const result = yield* caller.submit(
        person,
        "lake",
        click(env.now),
        "first"
      );

      order.push("approval");
      expect(order).toEqual(["notice", "destination", "approval"]);
      expect(result.reply).toMatchObject({
        phase: "Ready",
        revision: revision + 2,
      });
      expect(yield* changes).toEqual(["Signed", "Released", "Targeted"]);
      expect(yield* draft).toMatchObject({
        revision: revision + 3,
        destination: next,
      });
      expect((yield* draft).stage._tag).toBe("Editing");
      expect(offers).toEqual([]);
    })
);

it.effect(
  "a second click can commit after its caller is cut off and replays the original receipt after handover",
  () =>
    Effect.gen(function* interruptedClick() {
      const {
        store,
        host,
        ports,
        draft,
        revision,
        click,
        env,
        offers,
        changes,
        checksum,
      } = yield* ready();

      const started = yield* Deferred.make<boolean>();
      const interrupted = yield* Deferred.make<boolean>();
      const second = click(12);

      const connection: Storage = {
        ...store,
        transact: (id, key, decide) =>
          Effect.andThen(
            Deferred.succeed(started, true),
            store.transact(id, key, decide)
          ),
      };

      const other = yield* openHost(connection, ports);

      const caller = yield* openHost(store, {
        ...ports,
        approvers: Effect.fnUntraced(function* list() {
          yield* other.submit(person, "lake", second, "second").pipe(
            Effect.orDie,
            Effect.onInterrupt(() => Deferred.succeed(interrupted, true))
          );

          return [person.id];
        }),
      });

      const first = yield* caller
        .submit(person, "lake", click(16), "first")
        .pipe(Effect.result, Effect.forkChild);

      yield* Deferred.await(started);
      yield* TestClock.adjust(6000);
      expect((yield* Fiber.join(first))._tag).toBe("Failure");

      const saved = yield* store.transact("lake", "second", (_, previous) =>
        previous
          ? Effect.succeed(previous.result)
          : Effect.die(new Error("No receipt"))
      );

      if (!Predicate.isTagged(saved, "Accepted")) {
        throw new Error("Expected a stored approval");
      }

      expect(yield* Deferred.isDone(interrupted)).toBe(true);
      expect(saved.receipt.reply).toMatchObject({
        phase: "Approved",
        revision: revision + 1,
      });
      expect(yield* changes).toEqual(["Signed"]);
      env.now = 12;
      yield* sweep(host);
      expect((yield* draft).stage._tag).toBe("HandedOver");
      expect(yield* host.submit(person, "lake", second, "second")).toEqual(
        saved.receipt
      );
      yield* wake(host, "lake");
      expect(offers).toHaveLength(1);
      expect(offers[0]?.mail).toEqual(mail);
      expect(offers[0]).toMatchObject({
        due: 12,
        checksum,
        person: person.id,
        destination,
      });
      expect((yield* changes).filter((tag) => tag === "Signed")).toHaveLength(
        1
      );
    })
);
