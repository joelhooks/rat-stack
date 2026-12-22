import type { Effect, Layer, Option, Redacted } from "effect";

import type { AbuseScore } from "./abuse-score.js";
import type { IntakeApplicationsUnavailable } from "./intake-applications-unavailable.js";
import type { ContactRef, IntakeEvents } from "./intake-events.js";
import type { IntakeAnswers } from "./intake-questions.js";
import type { IntakeTicket } from "./intake-ticket.js";
import type { JoinIdentity } from "./join-identity.js";

export interface SealedRow {
  readonly id: string;
  readonly sealed: string;
}

export interface IntakeVaultStub {
  readonly intakeErase: () => Effect.Effect<void>;
  readonly intakeKey: (candidate: string) => Effect.Effect<string>;
  readonly intakeStore: (rows: readonly SealedRow[]) => Effect.Effect<void>;
}

export type TicketBinding = "first" | "same" | "other";

export interface TicketBindingStub {
  readonly bindTicket: (
    submissionId: string,
    expiresAt: number
  ) => Effect.Effect<TicketBinding>;
}

export interface IntakeTicketSettings {
  readonly tickets: (nonce: string) => TicketBindingStub;
  readonly tokenSecret: Redacted.Redacted;
}

export interface IntakeSettings extends IntakeTicketSettings {
  readonly events?: Layer.Layer<IntakeEvents>;
  readonly typesafeApiKey: Option.Option<Redacted.Redacted>;
  readonly vault: (actor: ContactRef) => IntakeVaultStub;
}

export type UnsealedApplication = typeof JoinIdentity.Type & {
  readonly answers: IntakeAnswers;
  readonly contactRef: ContactRef;
  readonly hold: boolean;
  readonly score: number;
  readonly share: boolean;
  readonly signals: readonly string[];
  readonly source: "agent";
  readonly submissionId: string;
  readonly submittedAt: string;
};

export interface IntakeAdapter {
  readonly intake: (
    settings: IntakeSettings
  ) => Layer.Layer<AbuseScore | IntakeEvents | IntakeTicket>;
  readonly tickets: (
    settings: IntakeTicketSettings
  ) => Layer.Layer<IntakeTicket>;
  readonly unseal: (
    rows: readonly SealedRow[],
    key: string
  ) => Effect.Effect<UnsealedApplication, IntakeApplicationsUnavailable>;
}
