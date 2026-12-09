import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { ContactForgotten } from "../Shelf/ContactForgotten.event.ts";
import { RequestDeclined } from "../Shelf/Decline.command.ts";
import { RequestExpired } from "../Shelf/ExpireRequest.command.ts";
import { ContactPurged } from "../Shelf/PurgeContact.command.ts";
import { Shelf } from "../Shelf/Shelf.aggregate.ts";
import {
  RequestCancelled,
  RequestWithdrawn,
} from "../Shelf/WithdrawRequest.command.ts";
import { ContactVault } from "./ContactVault.ts";

export class ContactRetention extends Domain.Projection(
  "ContactRetention",
  {
    from: [Shelf],
    key: Shelf,
    on: [
      RequestDeclined,
      RequestExpired,
      RequestWithdrawn,
      RequestCancelled,
      ContactForgotten,
      ContactPurged,
    ],
  },
  {
    description:
      "Delete a sealed contact from the vault as soon as its request no longer needs it, and remember the id so no retry writes it back.",
  }
) {}

export const ContactRetentionLive = ContactRetention.toLayer(
  Effect.gen(function* contactRetentionHandler() {
    const vault = yield* ContactVault;

    return Effect.fn("ContactRetention.forget")(function* forget(batch) {
      yield* vault.forget(batch.map(({ event }) => event.requestId));
    });
  }),
  { batch: { size: 50 } }
);
