import * as Schema from "effect/Schema";

import {
  ContactDigest,
  Country,
  DAY_MILLIS,
  Kid,
  PersonKey,
  RequestStatus,
  SecretDigest,
  Sku,
} from "./SwagValues.ts";

export const ShelfRequest = Schema.Struct({
  sku: Sku,
  country: Country,
  status: RequestStatus,
  emailKey: PersonKey,
  addressKey: PersonKey,
  sourceKey: PersonKey,
  secretDigest: SecretDigest,
  contactDigest: ContactDigest,
  kid: Kid,
  receivedAt: Schema.Finite,
  expiresAt: Schema.Finite,
  unitHeld: Schema.Boolean,
  contactKept: Schema.Boolean,
  purgeAt: Schema.NullOr(Schema.Finite),
  duplicateAddressHint: Schema.Boolean,
});

export const ShelfState = Schema.Struct({
  counts: Schema.Record(Schema.String, Schema.Int),
  approved: Schema.Record(Schema.String, Schema.Int),
  shipped: Schema.Record(Schema.String, Schema.Int),
  requests: Schema.Record(Schema.String, ShelfRequest),
  shipTo: Schema.Array(Country),
});

export const emptyShelf: typeof ShelfState.Type = {
  counts: {},
  approved: {},
  shipped: {},
  requests: {},
  shipTo: [],
};

export const countOf = (state: typeof ShelfState.Type, sku: string) =>
  state.counts[sku] ?? 0;

export const approvedOf = (state: typeof ShelfState.Type, sku: string) =>
  state.approved[sku] ?? 0;

export const shippedOf = (state: typeof ShelfState.Type, sku: string) =>
  state.shipped[sku] ?? 0;

export const committedOf = (state: typeof ShelfState.Type, sku: string) =>
  approvedOf(state, sku) + shippedOf(state, sku);

export const availableOf = (state: typeof ShelfState.Type, sku: string) =>
  countOf(state, sku) - committedOf(state, sku);

export const statusAt = (
  request: typeof ShelfRequest.Type,
  nowMillis: number
): typeof RequestStatus.Type =>
  request.status === "pending" && request.expiresAt <= nowMillis
    ? "expired"
    : request.status;

export const pendingOf = (
  state: typeof ShelfState.Type,
  sku: string,
  nowMillis: number
) =>
  Object.values(state.requests).filter(
    (request) =>
      request.sku === sku && statusAt(request, nowMillis) === "pending"
  ).length;

export const isActive = (
  request: typeof ShelfRequest.Type,
  nowMillis: number
) => {
  const status = statusAt(request, nowMillis);

  return status === "pending" || status === "approved";
};

export const sourceCountOf = (
  state: typeof ShelfState.Type,
  sourceKey: string,
  nowMillis: number
) =>
  Object.values(state.requests).filter(
    (request) =>
      request.sourceKey === sourceKey &&
      request.status !== "withdrawn" &&
      request.receivedAt > nowMillis - DAY_MILLIS
  ).length;

export const openAtAddressOf = (
  state: typeof ShelfState.Type,
  addressKey: string,
  nowMillis: number
) =>
  Object.values(state.requests).filter(
    (request) =>
      request.addressKey === addressKey && isActive(request, nowMillis)
  ).length;

export const withRequest = (
  state: typeof ShelfState.Type,
  requestId: string,
  change: (request: typeof ShelfRequest.Type) => typeof ShelfRequest.Type
): typeof ShelfState.Type => {
  const request = state.requests[requestId];

  return request === undefined
    ? state
    : {
        ...state,
        requests: { ...state.requests, [requestId]: change(request) },
      };
};

export const adjust = (
  counter: Readonly<Record<string, number>>,
  sku: string,
  delta: number
) => ({ ...counter, [sku]: (counter[sku] ?? 0) + delta });
