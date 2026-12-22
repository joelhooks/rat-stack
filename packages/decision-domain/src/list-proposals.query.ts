import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { authorizeRead, deskOf } from "./authority.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { InboxIndex } from "./inbox-index.projection.ts";
import { InboxStore } from "./inbox-store.ts";
import { InboxUnavailable } from "./inbox-unavailable.rejection.ts";
import { inboxTake } from "./inbox.ts";
import { InvalidInboxInput } from "./invalid-inbox-input.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { CardRecord } from "./values.ts";

export class ListProposals extends Domain.Query(
  "ListProposals",
  {
    success: CardRecord,
    paged: true,
    waitsFor: [InboxIndex],
    middleware: [RequireDecisionActor],
    rejects: [InboxUnavailable, InvalidInboxInput, Unauthorized],
  },
  {
    description:
      "List the proposals waiting for Switchboard. A desk sees only its own, and a person is refused.",
  }
) {}

export const ListProposalsLive = ListProposals.toLayer(
  Effect.gen(function* listProposalsHandler() {
    const store = yield* InboxStore;

    return Effect.fn("ListProposals.handle")(function* handle(_input, page) {
      const actor = yield* authorizeRead("ListProposals");

      return yield* store.proposals(Option.getOrNull(deskOf(actor)), page);
    });
  }),
  { take: inboxTake }
);
