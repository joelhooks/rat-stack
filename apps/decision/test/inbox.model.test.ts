import { expect, it } from "@effect/vitest";
import type { InboxStoreService } from "@rat-stack/decision-domain/inbox-store";
import { InboxStreamFrame } from "@rat-stack/decision-domain/inbox-stream";
import { Bucket } from "@rat-stack/decision-domain/values";
import type {
  BulletinRecord,
  CardRecord,
} from "@rat-stack/decision-domain/values";
import { Arbitrary, Effect, Schema } from "effect";

import {
  as,
  decodeFrames,
  draft,
  openCard,
  startServer,
  tap,
} from "./harness.ts";

const Move = Schema.Struct({
  act: Schema.Literals([
    "propose",
    "open",
    "triage",
    "annotate",
    "snooze",
    "answer",
    "undo",
    "close",
    "post",
    "acknowledge",
  ]),
  id: Schema.Literals(["item-1", "item-2", "item-3"]),
  bucket: Bucket,
  wait: Schema.Literals([0, 5000, 20_000]),
});

const History = Schema.Array(Move).check(Schema.isBetweenLength(6, 24));

type Server = Effect.Success<ReturnType<typeof startServer>>;

const { ownerDesk: _desk, sideChatRef: _chat, ...proposal } = draft;

const requestOf = Effect.fnUntraced(function* requestOf(
  { act, bucket, id }: typeof Move.Type,
  at: number,
  step: number
) {
  const target = id;

  const requests = {
    propose: ["/desk/ProposeDecision", as.press, { card: proposal }],
    open: [
      "/switchboard/OpenDecision",
      as.switchboard,
      openCard(target, { bucket }).input,
    ],
    triage: [
      "/switchboard/TriageDecision",
      as.switchboard,
      { patch: { bucket } },
    ],
    annotate: [
      "/switchboard/AnnotateDecision",
      as.switchboard,
      { body: `Synthetic note ${String(step)}` },
    ],
    snooze: [
      "/person/SnoozeDecision",
      as.person,
      { snoozedUntil: at + 15_000 },
    ],
    undo: ["/person/UndoDecision", as.person, { submissionKey: "tap-0" }],
    close: [
      "/switchboard/CloseDecision",
      as.switchboard,
      { reason: "covered" },
    ],
    post: [
      "/switchboard/PostBulletin",
      as.switchboard,
      { bucket, headline: "Synthetic", body: "Notice.", ownerDesk: "press" },
    ],
    acknowledge: ["/person/AckBulletin", as.person, {}],
    answer: [
      "/person/SubmitDecision",
      as.person,
      (yield* tap(target, { cardRevision: 0 }, "tap-0")).input,
    ],
  } as const;

  const [path, headers, input] = requests[act];

  return { path, headers, body: { target, input } };
});

const play = Effect.fnUntraced(function* play(
  server: Server,
  history: typeof History.Type
) {
  let at = 0;

  for (const [step, move] of history.entries()) {
    at += move.wait;
    yield* server.moveTo(at);
    yield* server.drain;
    const { path, ...request } = yield* requestOf(move, at, step);
    const { status } = yield* server.send("POST", path, request);
    expect(status, path).not.toBe(503);
  }
});

const readAll = Effect.fnUntraced(function* readAll(
  store: Pick<InboxStoreService, "bulletins" | "counts" | "inbox" | "proposals">
) {
  const pages: unknown[] = [yield* store.counts];

  for (const read of [
    ...(["open", "snoozed", "answered"] as const).flatMap((view) =>
      [undefined, "urgent" as const].flatMap((bucket) =>
        [null, "press", "studio"].map(
          (desk) => (after: string | undefined) =>
            store.inbox({ view, bucket }, desk, { take: 1, after })
        )
      )
    ),
    (after: string | undefined) => store.proposals(null, { take: 1, after }),
    (after: string | undefined) =>
      store.proposals("studio", { take: 1, after }),
    (after: string | undefined) => store.bulletins({}, { take: 1, after }),
    (after: string | undefined) =>
      store.bulletins({ acknowledged: true }, { take: 1, after }),
  ]) {
    let cursor: string | null | undefined;

    while (cursor !== null) {
      const page: {
        readonly entries: readonly unknown[];
        readonly cursor: string | null;
      } = yield* read(cursor);

      pages.push(page);
      ({ cursor } = page);
    }
  }

  return pages;
});

it.effect.prop(
  "the SQL index answers every read exactly as the domain's own memory index does",
  { history: Arbitrary.schema(History) },
  ({ history }) =>
    Effect.gen(function* sameReads() {
      const server = yield* startServer();
      yield* play(server, history);

      expect(yield* readAll(server.index)).toEqual(
        yield* readAll(server.reference.service)
      );

      expect(server.failures).toEqual([]);
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 40 } }
);

interface Screen {
  readonly cards: ReadonlyMap<string, typeof CardRecord.Type>;
  readonly bulletins: ReadonlyMap<string, typeof BulletinRecord.Type>;
  readonly counts: unknown;
  readonly cursor: number;
}

const blank: Screen = {
  cards: new Map(),
  bulletins: new Map(),
  counts: { urgent: 0, waiting: 0, someday: 0 },
  cursor: 0,
};

const byId = <Entry extends { readonly id: string }>(
  entries: readonly Entry[]
) => new Map(entries.map((entry) => [entry.id, entry]));

const show = (screen: Screen, frame: typeof InboxStreamFrame.Type): Screen =>
  InboxStreamFrame.match(frame, {
    SnapshotResync: ({ bulletins, counts, cursor, records }) => ({
      cards: byId(records),
      bulletins: byId(bulletins),
      counts,
      cursor,
    }),
    InboxChanged: ({ bulletin, counts, cursor, deletedId, record }) => {
      expect(cursor).toBe(screen.cursor + 1);
      const cards = new Map(screen.cards);
      const bulletins = new Map(screen.bulletins);

      if (record !== undefined) {
        cards.set(record.id, record);
      }

      if (deletedId !== undefined) {
        cards.delete(deletedId);
      }

      if (bulletin?.acknowledgedAt !== undefined) {
        bulletins.delete(bulletin.id);
      } else if (bulletin !== undefined) {
        bulletins.set(bulletin.id, bulletin);
      }

      return { cards, bulletins, counts, cursor };
    },
  });

const showAll = (
  screen: Screen,
  frames: readonly (typeof InboxStreamFrame.Type)[]
) => {
  let current = screen;

  for (const frame of frames) {
    current = show(current, frame);
  }

  return current;
};

const settled = ({ bulletins, cards, counts, cursor }: Screen) => ({
  bulletins: [...bulletins.values()].toSorted((a, b) => (a.id < b.id ? -1 : 1)),
  cards: [...cards.values()].toSorted((a, b) => (a.id < b.id ? -1 : 1)),
  counts,
  cursor,
});

it.effect.prop(
  "a client that reconnects from any cursor ends on the same screen as a fresh one",
  { history: Arbitrary.schema(History) },
  ({ history }) =>
    Effect.gen(function* sameScreen() {
      const server = yield* startServer({ limits: { retainedFrames: 5 } });
      yield* play(server, history);

      const fetchFrames = Effect.fnUntraced(function* fetchFrames(
        since: number
      ) {
        const { text } = yield* server.send(
          "GET",
          `/stream?since=${String(since)}`,
          { headers: as.person }
        );

        return yield* decodeFrames(text);
      });

      const fresh = showAll(blank, yield* fetchFrames(0));
      expect(fresh.counts).toEqual(yield* server.index.counts);
      let screen = blank;

      for (const frame of [undefined, ...server.pushed]) {
        screen = frame === undefined ? screen : show(screen, frame);

        const caughtUp = showAll(screen, yield* fetchFrames(screen.cursor));

        expect(settled(caughtUp)).toEqual(settled(fresh));
      }

      for (const { bulletin, record } of server.pushed.filter(
        InboxStreamFrame.guards.InboxChanged
      )) {
        expect(record?.state).not.toBe("proposed");
        expect(record === undefined || bulletin === undefined).toBe(true);
      }
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 40 } }
);
