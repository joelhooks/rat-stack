import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { AddressBusy } from "./AddressBusy.rejection.ts";
import { AlreadyRequested } from "./AlreadyRequested.rejection.ts";
import { Approve, RequestApproved } from "./Approve.command.ts";
import { ContactForgotten } from "./ContactForgotten.event.ts";
import { Decline, RequestDeclined } from "./Decline.command.ts";
import { ExpireRequest, RequestExpired } from "./ExpireRequest.command.ts";
import { FitReused } from "./FitReused.rejection.ts";
import { HideFromWall, WallHidden } from "./HideFromWall.command.ts";
import {
  MarkShipped,
  NotApproved,
  RequestShipped,
} from "./MarkShipped.command.ts";
import { MutantClaimed } from "./MutantClaimed.rejection.ts";
import { NotPublishable } from "./NotPublishable.rejection.ts";
import { NotShippingThere } from "./NotShippingThere.rejection.ts";
import { OutOfStock } from "./OutOfStock.rejection.ts";
import { ProofDoesNotCoverItem } from "./ProofDoesNotCoverItem.rejection.ts";
import {
  ConfessionPublished,
  PublishConfession,
} from "./PublishConfession.command.ts";
import { ContactPurged, PurgeContact } from "./PurgeContact.command.ts";
import { itemOf, SWAG_PER_PERSON_PER_DROP } from "./Qualification.ts";
import { RateSin, SinRated } from "./RateSin.command.ts";
import { ContactRead, RecordContactRead } from "./RecordContactRead.command.ts";
import { ReleaseUnit, UnitReleased } from "./ReleaseUnit.command.ts";
import { RequestNotFound } from "./RequestNotFound.rejection.ts";
import { CountBelowCommitted, CountSet, SetCount } from "./SetCount.command.ts";
import { SetShipTo, ShipToSet } from "./SetShipTo.command.ts";
import { ShelfId } from "./Shelf.id.ts";
import {
  adjust,
  approvedOf,
  availableOf,
  committedOf,
  emptyShelf,
  fitClaimedOf,
  heldByPersonOf,
  isActive,
  mutantClaimedOf,
  openAtAddressOf,
  pendingOf,
  ShelfState,
  shippedOf,
  sourceCountOf,
  statusAt,
  withRequest,
} from "./ShelfState.ts";
import { SourceBusy } from "./SourceBusy.rejection.ts";
import {
  QualifiedRequestReceived,
  SubmitQualifiedRequest,
} from "./SubmitQualifiedRequest.command.ts";
import { RequestReceived, SubmitRequest } from "./SubmitRequest.command.ts";
import {
  ADDRESS_LIMIT,
  constantTimeEqual,
  DAY_MILLIS,
  PENDING_DAYS,
  QUEUE_FACTOR,
  RequestId,
  SHIPPED_RETENTION_DAYS,
  SOURCE_LIMIT,
} from "./SwagValues.ts";
import {
  ConfessionUnpublished,
  UnpublishConfession,
} from "./UnpublishConfession.command.ts";
import {
  RequestCancelled,
  RequestWithdrawn,
  WithdrawRequest,
} from "./WithdrawRequest.command.ts";

const millisOf = (now: DateTime.Utc) => DateTime.toEpochMillis(now);

const liveRequest = (
  state: typeof ShelfState.Type,
  requestId: string,
  nowMillis: number
) => {
  const request = state.requests[requestId];

  return request === undefined
    ? undefined
    : { ...request, status: statusAt(request, nowMillis) };
};

const sharingAddress = (
  state: typeof ShelfState.Type,
  addressKey: string,
  nowMillis: number
) =>
  Object.entries(state.requests)
    .filter(
      ([, request]) =>
        isActive(request, nowMillis) && request.addressKey === addressKey
    )
    .map(([requestId]) => RequestId.make(requestId));

const received = (
  state: typeof ShelfState.Type,
  event: RequestReceived | QualifiedRequestReceived
): typeof ShelfState.Type => {
  const {
    _tag: _ignoredTag,
    requestId,
    receivedAt,
    expiresAt,
    sharesAddressWith,
    ...fields
  } = event;

  const flagged = Object.fromEntries(
    Object.entries(state.requests).map(([existingId, request]) => [
      existingId,
      sharesAddressWith.some((shared) => shared === existingId)
        ? { ...request, duplicateAddressHint: true }
        : request,
    ])
  );

  return {
    ...state,
    requests: {
      ...flagged,
      [requestId]: {
        ...fields,
        status: "pending",
        receivedAt,
        expiresAt,
        unitHeld: false,
        contactKept: true,
        purgeAt: null,
        duplicateAddressHint: sharesAddressWith.length > 0,
      },
    },
  };
};

const offTheWall = (
  request: (typeof ShelfState.Type)["requests"][string]
): (typeof ShelfState.Type)["requests"][string] => {
  const { published: _published, ...rest } = request;

  return rest;
};

export class Shelf extends Domain.Aggregate(
  "Shelf",
  {
    id: ShelfId,
    state: ShelfState,
    initial: emptyShelf,
    commands: [
      SetCount,
      SetShipTo,
      SubmitRequest,
      SubmitQualifiedRequest,
      Approve,
      RateSin,
      PublishConfession,
      UnpublishConfession,
      HideFromWall,
      Decline,
      MarkShipped,
      ReleaseUnit,
      WithdrawRequest,
      ExpireRequest,
      PurgeContact,
      RecordContactRead,
    ],
    decide: {
      SetCount: (state, command) => {
        const committed = committedOf(state, command.sku);

        if (command.count < committed) {
          return new CountBelowCommitted({
            sku: command.sku,
            requested: command.count,
            committed,
            approved: approvedOf(state, command.sku),
            shipped: shippedOf(state, command.sku),
          });
        }

        return state.counts[command.sku] === command.count
          ? []
          : [new CountSet({ sku: command.sku, count: command.count })];
      },
      SetShipTo: (_state, command) => [
        new ShipToSet({
          countries: [...new Set(command.countries)].toSorted(),
        }),
      ],
      SubmitRequest: (state, command, { now }) => {
        const nowMillis = millisOf(now);

        if (state.requests[command.requestId] !== undefined) {
          return [];
        }

        if (!state.shipTo.includes(command.country)) {
          return new NotShippingThere({ country: command.country });
        }

        const available = availableOf(state, command.sku);

        if (available <= 0) {
          return new OutOfStock({ sku: command.sku, reason: "none_free" });
        }

        if (
          pendingOf(state, command.sku, nowMillis) >=
          QUEUE_FACTOR * available
        ) {
          return new OutOfStock({ sku: command.sku, reason: "queue_full" });
        }

        const requests = Object.entries(state.requests);

        if (
          requests.some(
            ([, request]) =>
              isActive(request, nowMillis) &&
              constantTimeEqual(request.emailKey, command.emailKey)
          )
        ) {
          return new AlreadyRequested();
        }

        if (
          openAtAddressOf(state, command.addressKey, nowMillis) >= ADDRESS_LIMIT
        ) {
          return new AddressBusy();
        }

        if (
          sourceCountOf(state, command.sourceKey, nowMillis) >= SOURCE_LIMIT
        ) {
          return new SourceBusy();
        }

        return [
          new RequestReceived({
            requestId: command.requestId,
            sku: command.sku,
            country: command.country,
            emailKey: command.emailKey,
            addressKey: command.addressKey,
            sourceKey: command.sourceKey,
            secretDigest: command.secretDigest,
            contactDigest: command.contactDigest,
            kid: command.kid,
            receivedAt: nowMillis,
            expiresAt: nowMillis + PENDING_DAYS * DAY_MILLIS,
            sharesAddressWith: sharingAddress(
              state,
              command.addressKey,
              nowMillis
            ),
          }),
        ];
      },
      SubmitQualifiedRequest: (state, command, { now }) => {
        const nowMillis = millisOf(now);

        if (state.requests[command.requestId] !== undefined) {
          return [];
        }

        if (!state.shipTo.includes(command.country)) {
          return new NotShippingThere({ country: command.country });
        }

        const item = itemOf(command.sku);

        if (item === "shirt" && command.proofKind !== "mutant") {
          return new ProofDoesNotCoverItem();
        }

        const available = availableOf(state, command.sku);

        if (available <= 0) {
          return new OutOfStock({ sku: command.sku, reason: "none_free" });
        }

        if (
          pendingOf(state, command.sku, nowMillis) >=
          QUEUE_FACTOR * available
        ) {
          return new OutOfStock({ sku: command.sku, reason: "queue_full" });
        }

        if (
          heldByPersonOf(state, command.emailKey, item, nowMillis) >=
          SWAG_PER_PERSON_PER_DROP[item]
        ) {
          return new AlreadyRequested();
        }

        if (
          openAtAddressOf(state, command.addressKey, nowMillis) >= ADDRESS_LIMIT
        ) {
          return new AddressBusy();
        }

        if (
          sourceCountOf(state, command.sourceKey, nowMillis) >= SOURCE_LIMIT
        ) {
          return new SourceBusy();
        }

        if (
          command.mutantKey !== undefined &&
          mutantClaimedOf(state, command.mutantKey, nowMillis)
        ) {
          return new MutantClaimed();
        }

        if (fitClaimedOf(state, command.fitKeys, nowMillis)) {
          return new FitReused();
        }

        const { _tag: _ignoredTag, ...fields } = command;

        return [
          new QualifiedRequestReceived({
            ...fields,
            receivedAt: nowMillis,
            expiresAt: nowMillis + PENDING_DAYS * DAY_MILLIS,
            sharesAddressWith: sharingAddress(
              state,
              command.addressKey,
              nowMillis
            ),
          }),
        ];
      },
      RateSin: (state, command, { now }) => {
        const request = liveRequest(state, command.requestId, millisOf(now));

        if (
          request?.proofKind !== "sin" ||
          !(
            request.status === "pending" ||
            request.status === "approved" ||
            request.status === "shipped"
          )
        ) {
          return new RequestNotFound();
        }

        return request.severity === command.severity &&
          request.sinCategory === command.category
          ? []
          : [
              new SinRated({
                requestId: command.requestId,
                severity: command.severity,
                category: command.category,
              }),
            ];
      },
      PublishConfession: (state, command, { now }) => {
        const request = liveRequest(state, command.requestId, millisOf(now));

        if (request === undefined) {
          return new NotPublishable({ reason: "not-found" });
        }

        if (request.proofKind !== "sin") {
          return new NotPublishable({ reason: "not-a-sin" });
        }

        if (request.status !== "approved" && request.status !== "shipped") {
          return new NotPublishable({ reason: "not-approved" });
        }

        if (request.wall !== "show") {
          return new NotPublishable({ reason: "wall-hide" });
        }

        if (request.wallHidden === true) {
          return new NotPublishable({ reason: "hidden" });
        }

        if (request.severity === undefined) {
          return new NotPublishable({ reason: "unrated" });
        }

        const { entry } = command;

        if (
          entry.category !== request.sinCategory ||
          entry.severity !== request.severity ||
          entry.language !== request.language ||
          (entry.agent !== undefined && entry.agent !== request.agent)
        ) {
          return new NotPublishable({ reason: "entry-mismatch" });
        }

        return request.published?.entryDigest === command.entryDigest
          ? []
          : [
              new ConfessionPublished({
                requestId: command.requestId,
                entryDigest: command.entryDigest,
                month: command.entry.month,
              }),
            ];
      },
      UnpublishConfession: (state, command) =>
        state.requests[command.requestId]?.published === undefined
          ? []
          : [new ConfessionUnpublished({ requestId: command.requestId })],
      HideFromWall: (state, command) => {
        const request = state.requests[command.requestId];

        if (
          request === undefined ||
          !constantTimeEqual(request.secretDigest, command.secretDigest)
        ) {
          return new RequestNotFound();
        }

        return request.wallHidden === true
          ? []
          : [new WallHidden({ requestId: command.requestId })];
      },
      Approve: (state, command, { now }) => {
        const request = liveRequest(state, command.requestId, millisOf(now));

        if (request?.status === "approved") {
          return [];
        }

        if (request?.status !== "pending") {
          return new RequestNotFound();
        }

        return availableOf(state, request.sku) <= 0
          ? new OutOfStock({ sku: request.sku, reason: "none_free" })
          : [
              new RequestApproved({
                requestId: command.requestId,
                sku: request.sku,
              }),
            ];
      },
      Decline: (state, command, { now }) => {
        const request = liveRequest(state, command.requestId, millisOf(now));

        return request?.status === "pending" || request?.status === "approved"
          ? [
              new RequestDeclined({
                requestId: command.requestId,
                sku: request.sku,
                from: request.status,
                reason: command.reason,
              }),
            ]
          : new RequestNotFound();
      },
      MarkShipped: (state, command, { now }) => {
        const request = liveRequest(state, command.requestId, millisOf(now));

        if (request === undefined) {
          return new RequestNotFound();
        }

        if (
          request.status === "approved" ||
          (request.status === "cancelled" && request.unitHeld)
        ) {
          return [
            new RequestShipped({
              requestId: command.requestId,
              sku: request.sku,
              purgeAt: millisOf(now) + SHIPPED_RETENTION_DAYS * DAY_MILLIS,
            }),
          ];
        }

        return request.status === "pending"
          ? new NotApproved({ requestId: command.requestId })
          : new RequestNotFound();
      },
      ReleaseUnit: (state, command) => {
        const request = state.requests[command.requestId];

        return request?.status === "cancelled" && request.unitHeld
          ? [
              new UnitReleased({
                requestId: command.requestId,
                sku: request.sku,
              }),
            ]
          : new RequestNotFound();
      },
      WithdrawRequest: (state, command, { now }) => {
        const request = liveRequest(state, command.requestId, millisOf(now));

        if (
          request === undefined ||
          !constantTimeEqual(request.secretDigest, command.secretDigest)
        ) {
          return new RequestNotFound();
        }

        if (request.status === "pending") {
          return [new RequestWithdrawn({ requestId: command.requestId })];
        }

        if (
          request.status === "expired" &&
          state.requests[command.requestId]?.status === "pending"
        ) {
          return [new RequestExpired({ requestId: command.requestId })];
        }

        if (request.status === "approved") {
          return [
            new RequestCancelled({
              requestId: command.requestId,
              sku: request.sku,
            }),
          ];
        }

        if (request.contactKept) {
          return [new ContactForgotten({ requestId: command.requestId })];
        }

        return request.wallHidden === true
          ? []
          : [new WallHidden({ requestId: command.requestId })];
      },
      ExpireRequest: (state, command, { now }) => {
        const request = state.requests[command.requestId];

        return request?.status === "pending" &&
          request.expiresAt <= millisOf(now)
          ? [new RequestExpired({ requestId: command.requestId })]
          : [];
      },
      PurgeContact: (state, command, { now }) => {
        const request = state.requests[command.requestId];

        return request?.status === "shipped" &&
          request.contactKept &&
          request.purgeAt !== null &&
          request.purgeAt <= millisOf(now)
          ? [new ContactPurged({ requestId: command.requestId })]
          : [];
      },
      RecordContactRead: (state, command) =>
        state.requests[command.requestId]?.contactKept === true
          ? [new ContactRead({ requestId: command.requestId })]
          : new RequestNotFound(),
    },
    evolve: {
      CountSet: (state, event): typeof ShelfState.Type => ({
        ...state,
        counts: { ...state.counts, [event.sku]: event.count },
      }),
      ShipToSet: (state, event): typeof ShelfState.Type => ({
        ...state,
        shipTo: event.countries,
      }),
      RequestReceived: received,
      QualifiedRequestReceived: received,
      SinRated: (state, event): typeof ShelfState.Type =>
        withRequest(state, event.requestId, (request) => ({
          ...request,
          severity: event.severity,
          sinCategory: event.category,
        })),
      ConfessionPublished: (state, event): typeof ShelfState.Type =>
        withRequest(state, event.requestId, (request) => ({
          ...request,
          published: { entryDigest: event.entryDigest, month: event.month },
        })),
      ConfessionUnpublished: (state, event): typeof ShelfState.Type =>
        withRequest(state, event.requestId, offTheWall),
      WallHidden: (state, event): typeof ShelfState.Type =>
        withRequest(state, event.requestId, (request) => ({
          ...offTheWall(request),
          wallHidden: true,
        })),
      RequestApproved: (state, event): typeof ShelfState.Type => ({
        ...withRequest(state, event.requestId, (request) => ({
          ...request,
          status: "approved",
          unitHeld: true,
        })),
        approved: adjust(state.approved, event.sku, 1),
      }),
      RequestDeclined: (state, event): typeof ShelfState.Type => ({
        ...withRequest(state, event.requestId, (request) => ({
          ...offTheWall(request),
          status: "declined",
          unitHeld: false,
          contactKept: false,
        })),
        approved:
          event.from === "approved"
            ? adjust(state.approved, event.sku, -1)
            : state.approved,
      }),
      RequestShipped: (state, event): typeof ShelfState.Type => ({
        ...withRequest(state, event.requestId, (request) => ({
          ...request,
          status: "shipped",
          unitHeld: false,
          purgeAt: event.purgeAt,
        })),
        approved: adjust(state.approved, event.sku, -1),
        shipped: adjust(state.shipped, event.sku, 1),
      }),
      UnitReleased: (state, event): typeof ShelfState.Type => ({
        ...withRequest(state, event.requestId, (request) => ({
          ...request,
          unitHeld: false,
        })),
        approved: adjust(state.approved, event.sku, -1),
      }),
      RequestWithdrawn: (state, event): typeof ShelfState.Type =>
        withRequest(state, event.requestId, (request) => ({
          ...offTheWall(request),
          wallHidden: true,
          status: "withdrawn",
          contactKept: false,
        })),
      RequestCancelled: (state, event): typeof ShelfState.Type =>
        withRequest(state, event.requestId, (request) => ({
          ...offTheWall(request),
          wallHidden: true,
          status: "cancelled",
          contactKept: false,
        })),
      ContactForgotten: (state, event): typeof ShelfState.Type =>
        withRequest(state, event.requestId, (request) => ({
          ...offTheWall(request),
          wallHidden: true,
          contactKept: false,
        })),
      RequestExpired: (state, event): typeof ShelfState.Type =>
        withRequest(state, event.requestId, (request) => ({
          ...request,
          status: "expired",
          contactKept: false,
        })),
      ContactPurged: (state, event): typeof ShelfState.Type =>
        withRequest(state, event.requestId, (request) => ({
          ...request,
          contactKept: false,
        })),
      ContactRead: (state): typeof ShelfState.Type => state,
    },
    reply: {
      SubmitRequest: (_state, events) => ({
        outcome: events.some(Schema.is(RequestReceived))
          ? ("received" as const)
          : ("exists" as const),
      }),
      SubmitQualifiedRequest: (_state, events) => ({
        outcome: events.some(Schema.is(QualifiedRequestReceived))
          ? ("received" as const)
          : ("exists" as const),
      }),
      HideFromWall: (_state, events) => ({ changed: events.length > 0 }),
      WithdrawRequest: (_state, events) => ({ changed: events.length > 0 }),
    },
  },
  {
    description:
      "All swag stock and requests, committed atomically so two approvals never spend one unit.",
  }
) {}
