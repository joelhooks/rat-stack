import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

import type { BulletinAcknowledged } from "./bulletin-acknowledged.event.ts";
import type { BulletinPosted } from "./bulletin-posted.event.ts";
import { BulletinRecord, WriteReceipt } from "./values.ts";

export const BulletinState = Schema.Struct({
  record: Schema.NullOr(BulletinRecord),
  writes: Schema.Array(WriteReceipt),
});

type State = typeof BulletinState.Type;

export type BulletinEvent = BulletinAcknowledged | BulletinPosted;

interface BulletinKey {
  readonly id: (typeof BulletinRecord.Type)["id"];
}

export const evolveBulletin = {
  BulletinPosted: (
    state: State,
    { content, postedAt, write }: BulletinPosted,
    { id }: BulletinKey
  ): State => ({
    record: { id, ...content, postedAt },
    writes: write === undefined ? state.writes : [...state.writes, write],
  }),
  BulletinAcknowledged: (
    state: State,
    { acknowledgedAt }: BulletinAcknowledged
  ): State =>
    state.record === null
      ? state
      : { ...state, record: { ...state.record, acknowledgedAt } },
};

export const foldBulletin = (
  state: State,
  event: BulletinEvent,
  key: BulletinKey
): State =>
  Match.valueTags(event, {
    BulletinPosted: (posted) =>
      evolveBulletin.BulletinPosted(state, posted, key),
    BulletinAcknowledged: (acknowledged) =>
      evolveBulletin.BulletinAcknowledged(state, acknowledged),
  });
