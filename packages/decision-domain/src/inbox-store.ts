import type * as Domain from "@alchemy.run/domain";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { BulletinEvent } from "./bulletin-state.ts";
import type { DecisionCardEvent } from "./card-state.ts";
import type { InboxUnavailable } from "./inbox-unavailable.rejection.ts";
import type { BulletinFilter, InboxFilter } from "./inbox.ts";
import type { InvalidInboxInput } from "./invalid-inbox-input.rejection.ts";
import type {
  BulletinId,
  BulletinRecord,
  CardRecord,
  DecisionId,
  InboxCounts,
} from "./values.ts";

export interface IndexRow<Id, Event> {
  readonly id: Id;
  readonly stream: string;
  readonly seq: number;
  readonly event: Event;
}

export type CardIndexRow = IndexRow<typeof DecisionId.Type, DecisionCardEvent>;

export type BulletinIndexRow = IndexRow<typeof BulletinId.Type, BulletinEvent>;

type Access<A> = Effect.Effect<A, InboxUnavailable | InvalidInboxInput>;

type Paged<A> = Access<Domain.Query.Page<A>>;

export interface InboxStoreService {
  readonly recordCards: (rows: readonly CardIndexRow[]) => Access<void>;
  readonly recordBulletins: (rows: readonly BulletinIndexRow[]) => Access<void>;
  readonly quarantine: (
    row: BulletinIndexRow | CardIndexRow,
    reason: string
  ) => Effect.Effect<void, InboxUnavailable>;
  readonly inbox: (
    filter: typeof InboxFilter.Type,
    desk: string | null,
    page: Domain.Query.PageRequest
  ) => Paged<typeof CardRecord.Type>;
  readonly proposals: (
    desk: string | null,
    page: Domain.Query.PageRequest
  ) => Paged<typeof CardRecord.Type>;
  readonly bulletins: (
    filter: typeof BulletinFilter.Type,
    page: Domain.Query.PageRequest
  ) => Paged<typeof BulletinRecord.Type>;
  readonly counts: Access<typeof InboxCounts.Type>;
}

export class InboxStore extends Context.Service<
  InboxStore,
  InboxStoreService
>()("@rat-stack/decision-domain/inbox-store/InboxStore") {}
