import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { foldBulletin } from "./bulletin-state.ts";
import { emptyCard, foldCard } from "./card-state.ts";
import { InboxStore } from "./inbox-store.ts";
import type {
  BulletinIndexRow,
  CardIndexRow,
  IndexRow,
} from "./inbox-store.ts";
import { bulletinPage, countInbox, inboxPage, proposalPage } from "./inbox.ts";
import { InvalidInboxInput } from "./invalid-inbox-input.rejection.ts";

type Rows<Row> = ReadonlyMap<string, Row>;

interface MemoryData {
  readonly cards: Rows<CardIndexRow>;
  readonly bulletins: Rows<BulletinIndexRow>;
  readonly quarantined: readonly {
    readonly row: BulletinIndexRow | CardIndexRow;
    readonly reason: string;
  }[];
}

const emptyData: MemoryData = {
  cards: new Map(),
  bulletins: new Map(),
  quarantined: [],
};

const append = Effect.fnUntraced(function* append<Id, Event>(
  stored: Rows<IndexRow<Id, Event>>,
  rows: readonly IndexRow<Id, Event>[]
) {
  const next = new Map(stored);

  for (const row of rows) {
    const key = `${row.stream}:${row.seq}`;
    const existing = next.get(key);

    if (
      existing !== undefined &&
      JSON.stringify(existing.event) !== JSON.stringify(row.event)
    ) {
      return yield* new InvalidInboxInput({
        cause: `Conflicting event at ${key}`,
      });
    }

    next.set(key, row);
  }

  return next;
});

const foldStreams = <Id, Event, State>(
  rows: Rows<IndexRow<Id, Event>>,
  initial: State,
  fold: (state: State, event: Event, key: { readonly id: Id }) => State
) => {
  const states = new Map<string, State>();

  for (const row of [...rows.values()].toSorted((a, b) => a.seq - b.seq)) {
    states.set(
      row.stream,
      fold(states.get(row.stream) ?? initial, row.event, { id: row.id })
    );
  }

  return [...states.values()];
};

export const openInboxMemory = Effect.gen(function* openInboxMemory() {
  const state = yield* Ref.make(emptyData);

  const cards = Ref.get(state).pipe(
    Effect.map((data) =>
      foldStreams(data.cards, emptyCard, foldCard).flatMap(({ record }) =>
        record === null ? [] : [record]
      )
    )
  );

  const bulletins = Ref.get(state).pipe(
    Effect.map((data) =>
      foldStreams(
        data.bulletins,
        { record: null, writes: [] },
        foldBulletin
      ).flatMap(({ record }) => (record === null ? [] : [record]))
    )
  );

  const service = InboxStore.of({
    recordCards: Effect.fn("InboxMemory.recordCards")(
      function* recordCards(rows) {
        const current = yield* Ref.get(state);
        const next = yield* append(current.cards, rows);
        yield* Ref.set(state, { ...current, cards: next });
      }
    ),
    recordBulletins: Effect.fn("InboxMemory.recordBulletins")(
      function* recordBulletins(rows) {
        const current = yield* Ref.get(state);
        const next = yield* append(current.bulletins, rows);
        yield* Ref.set(state, { ...current, bulletins: next });
      }
    ),
    quarantine: Effect.fn("InboxMemory.quarantine")((row, reason) =>
      Ref.update(state, (data) => ({
        ...data,
        quarantined: [...data.quarantined, { row, reason }],
      }))
    ),
    inbox: Effect.fn("InboxMemory.inbox")((filter, desk, page) =>
      cards.pipe(
        Effect.map((records) => inboxPage(records, filter, desk, page))
      )
    ),
    proposals: Effect.fn("InboxMemory.proposals")((desk, page) =>
      cards.pipe(Effect.map((records) => proposalPage(records, desk, page)))
    ),
    bulletins: Effect.fn("InboxMemory.bulletins")((filter, page) =>
      bulletins.pipe(
        Effect.map((records) => bulletinPage(records, filter, page))
      )
    ),
    counts: cards.pipe(Effect.map(countInbox)),
  });

  return { service, cards, bulletins, wipe: Ref.set(state, emptyData) };
});

export const InboxMemory = Layer.effect(
  InboxStore,
  openInboxMemory.pipe(Effect.map(({ service }) => service))
);
