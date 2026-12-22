import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { authorizeRead } from "./authority.ts";
import { BulletinIndex } from "./bulletin-index.projection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { InboxStore } from "./inbox-store.ts";
import { InboxUnavailable } from "./inbox-unavailable.rejection.ts";
import { BulletinFilter, inboxTake } from "./inbox.ts";
import { InvalidInboxInput } from "./invalid-inbox-input.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { BulletinRecord } from "./values.ts";

export class ListBulletins extends Domain.Query(
  "ListBulletins",
  {
    input: BulletinFilter.fields,
    success: BulletinRecord,
    paged: true,
    waitsFor: [BulletinIndex],
    middleware: [RequireDecisionActor],
    rejects: [InboxUnavailable, InvalidInboxInput, Unauthorized],
  },
  {
    description: "List bulletins, unread ones by default.",
  }
) {}

export const ListBulletinsLive = ListBulletins.toLayer(
  Effect.gen(function* listBulletinsHandler() {
    const store = yield* InboxStore;

    return Effect.fn("ListBulletins.handle")(function* handle(filter, page) {
      yield* authorizeRead("ListBulletins");

      return yield* store.bulletins(filter, page);
    });
  }),
  { take: inboxTake }
);
