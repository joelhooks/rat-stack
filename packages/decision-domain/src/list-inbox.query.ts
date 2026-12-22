import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { authorizeRead, deskOf } from "./authority.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { InboxIndex } from "./inbox-index.projection.ts";
import { InboxStore } from "./inbox-store.ts";
import { InboxUnavailable } from "./inbox-unavailable.rejection.ts";
import { InboxFilter, inboxTake } from "./inbox.ts";
import { InvalidInboxInput } from "./invalid-inbox-input.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { CardRecord } from "./values.ts";

export class ListInbox extends Domain.Query(
  "ListInbox",
  {
    input: InboxFilter.fields,
    success: CardRecord,
    paged: true,
    waitsFor: [InboxIndex],
    middleware: [RequireDecisionActor],
    rejects: [InboxUnavailable, InvalidInboxInput, Unauthorized],
  },
  {
    description:
      "List the decisions in front of the person, most urgent first and then oldest first. Proposals are never listed. A desk sees only its own cards.",
  }
) {}

export const ListInboxLive = ListInbox.toLayer(
  Effect.gen(function* listInboxHandler() {
    const store = yield* InboxStore;

    return Effect.fn("ListInbox.handle")(function* handle(filter, page) {
      const actor = yield* authorizeRead("ListInbox");

      return yield* store.inbox(filter, Option.getOrNull(deskOf(actor)), page);
    });
  }),
  { take: inboxTake }
);
