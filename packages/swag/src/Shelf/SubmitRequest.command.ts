import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { IntakeToken } from "../Intake.middleware.ts";
import { AddressBusy } from "./AddressBusy.rejection.ts";
import { AlreadyRequested } from "./AlreadyRequested.rejection.ts";
import { NotShippingThere } from "./NotShippingThere.rejection.ts";
import { OutOfStock } from "./OutOfStock.rejection.ts";
import { ShelfId } from "./Shelf.id.ts";
import { SourceBusy } from "./SourceBusy.rejection.ts";
import {
  ContactDigest,
  Country,
  Kid,
  PersonKey,
  RequestId,
  SecretDigest,
  Sku,
} from "./SwagValues.ts";

export const SubmittedRequest = {
  requestId: RequestId,
  sku: Sku,
  country: Country,
  emailKey: PersonKey,
  addressKey: PersonKey,
  sourceKey: PersonKey,
  secretDigest: SecretDigest,
  contactDigest: ContactDigest,
  kid: Kid,
};

export class RequestReceived extends Domain.Event("RequestReceived", {
  ...SubmittedRequest,
  receivedAt: Schema.Finite,
  expiresAt: Schema.Finite,
  sharesAddressWith: Schema.Array(RequestId),
}) {}

export class SubmitRequest extends Domain.Command(
  "SubmitRequest",
  {
    target: ShelfId,
    middleware: [IntakeToken],
    input: SubmittedRequest,
    events: [RequestReceived],
    rejects: [
      NotShippingThere,
      OutOfStock,
      AlreadyRequested,
      AddressBusy,
      SourceBusy,
    ],
    reply: { outcome: Schema.Literals(["received", "exists"]) },
  },
  {
    description:
      "Queue one request as pending. Nothing is reserved; Approve spends the unit. A request id already on the shelf changes nothing.",
  }
) {}
