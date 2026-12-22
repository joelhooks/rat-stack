import * as Schema from "effect/Schema";

import { StreamCursor } from "./inbox-stream.ts";
import { countInbox } from "./inbox.ts";
import {
  BulletinRecord,
  CardRecord,
  InboxCounts,
  Timestamp,
} from "./values.ts";

export const InboxColdExport = Schema.Struct({
  version: Schema.Literal(1),
  exportedAt: Timestamp,
  cursor: StreamCursor,
  cards: Schema.Array(CardRecord).annotate({
    description:
      "Every card, proposals included. Text is copied exactly, so {{name}} wrappers survive.",
  }),
  bulletins: Schema.Array(BulletinRecord),
  counts: InboxCounts,
}).annotate({
  description:
    "A cold copy of the inbox. It has no field for a credential, and decoding refuses any field it does not know.",
});

export const coldExportOf = ({
  exportedAt,
  cursor,
  cards,
  bulletins,
}: Pick<
  typeof InboxColdExport.Type,
  "bulletins" | "cards" | "cursor" | "exportedAt"
>): typeof InboxColdExport.Type => ({
  version: 1,
  exportedAt,
  cursor,
  cards,
  bulletins,
  counts: countInbox(cards),
});

const ColdExportJson = Schema.fromJsonString(InboxColdExport);

export const encodeColdExport = Schema.encodeEffect(ColdExportJson);

export const decodeColdExport = Schema.decodeUnknownEffect(ColdExportJson, {
  onExcessProperty: "error",
});
