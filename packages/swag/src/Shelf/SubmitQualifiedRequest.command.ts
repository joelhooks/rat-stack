import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { IntakeToken } from "../Intake.middleware.ts";
import { AddressBusy } from "./AddressBusy.rejection.ts";
import { AlreadyRequested } from "./AlreadyRequested.rejection.ts";
import { FitReused } from "./FitReused.rejection.ts";
import { MutantClaimed } from "./MutantClaimed.rejection.ts";
import { NotShippingThere } from "./NotShippingThere.rejection.ts";
import { OutOfStock } from "./OutOfStock.rejection.ts";
import { ProofDoesNotCoverItem } from "./ProofDoesNotCoverItem.rejection.ts";
import {
  AdoptionKind,
  CitedRoute,
  EvidenceDigest,
  ModelSlug,
  MutantGenre,
  ProofKind,
  SinCategory,
  SinLanguage,
  SizeBand,
  StackTag,
  SwagAgent,
  WallChoice,
} from "./Qualification.ts";
import { ShelfId } from "./Shelf.id.ts";
import { SourceBusy } from "./SourceBusy.rejection.ts";
import { SubmittedRequest } from "./SubmitRequest.command.ts";
import { PersonKey, RequestId } from "./SwagValues.ts";

export const Qualified = {
  proofKind: ProofKind,
  sinCategory: Schema.optionalKey(SinCategory),
  language: Schema.optionalKey(SinLanguage),
  mutantGenre: Schema.optionalKey(MutantGenre),
  mutantKey: Schema.optionalKey(PersonKey),
  fitKeys: Schema.Array(PersonKey).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(5)
  ),
  citedRoutes: Schema.Array(CitedRoute).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(5)
  ),
  spotCheckRoute: CitedRoute,
  adoptionKinds: Schema.Array(AdoptionKind).check(Schema.isMaxLength(7)),
  agent: Schema.optionalKey(SwagAgent),
  modelSlug: Schema.optionalKey(ModelSlug),
  stack: Schema.Array(StackTag).check(Schema.isMaxLength(22)),
  sizeBand: Schema.optionalKey(SizeBand),
  wall: WallChoice,
  evidenceDigest: EvidenceDigest,
};

export class QualifiedRequestReceived extends Domain.Event(
  "QualifiedRequestReceived",
  {
    ...SubmittedRequest,
    ...Qualified,
    receivedAt: Schema.Finite,
    expiresAt: Schema.Finite,
    sharesAddressWith: Schema.Array(RequestId),
  }
) {}

export class SubmitQualifiedRequest extends Domain.Command(
  "SubmitQualifiedRequest",
  {
    target: ShelfId,
    middleware: [IntakeToken],
    input: { ...SubmittedRequest, ...Qualified },
    events: [QualifiedRequestReceived],
    rejects: [
      NotShippingThere,
      ProofDoesNotCoverItem,
      OutOfStock,
      AlreadyRequested,
      AddressBusy,
      SourceBusy,
      MutantClaimed,
      FitReused,
    ],
    reply: { outcome: Schema.Literals(["received", "exists"]) },
  },
  {
    description:
      "Queue one qualified request as pending: enums, routes and keyed digests only, never the evidence text. A person may hold one hat and one shirt per drop, a mutant earns one item, and a fit note backs one open request. A request id already on the shelf changes nothing.",
  }
) {}
