import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ContactVault } from "./ContactVault.ts";

export interface VaultRows {
  readonly envelopes: Map<string, string>;
  readonly evidence: Map<string, string>;
  readonly forgotten: Set<string>;
}

export const emptyVaultRows = (): VaultRows => ({
  envelopes: new Map(),
  evidence: new Map(),
  forgotten: new Set(),
});

export const writeEvidence = (
  rows: VaultRows,
  requestId: string,
  envelope: string
) => {
  if (!rows.forgotten.has(requestId) && !rows.evidence.has(requestId)) {
    rows.evidence.set(requestId, envelope);
  }
};

export const writeEnvelope = (
  rows: VaultRows,
  requestId: string,
  envelope: string
) => {
  if (!rows.forgotten.has(requestId) && !rows.envelopes.has(requestId)) {
    rows.envelopes.set(requestId, envelope);
  }
};

export const contactVaultMemory = (rows: VaultRows) =>
  Layer.succeed(ContactVault, {
    read: Effect.fn("ContactVault.read")(
      (...[requestId]: Parameters<ContactVault["Service"]["read"]>) =>
        Effect.sync(() => Option.fromNullishOr(rows.envelopes.get(requestId)))
    ),
    readEvidence: Effect.fn("ContactVault.readEvidence")(
      (...[requestId]: Parameters<ContactVault["Service"]["readEvidence"]>) =>
        Effect.sync(() => Option.fromNullishOr(rows.evidence.get(requestId)))
    ),
    forget: Effect.fn("ContactVault.forget")(
      (...[requestIds]: Parameters<ContactVault["Service"]["forget"]>) =>
        Effect.sync(() => {
          for (const requestId of requestIds) {
            rows.envelopes.delete(requestId);
            rows.evidence.delete(requestId);
            rows.forgotten.add(requestId);
          }
        })
    ),
  });
