import { DrillId, RepoId } from "@rat-stack/standards/values";
import type { DrillHost, DrillRung } from "@rat-stack/standards/values";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { StewardApi } from "./steward-api.api.ts";

export class StewardDrillFailed extends Schema.TaggedError<
  StewardDrillFailed,
  { readonly brand: unique symbol }
>()("StewardDrillFailed", {
  phase: Schema.Literals([
    "healthz",
    "unauthenticated-refusal",
    "authenticated-parity",
    "rto-recording",
  ]),
  detail: Schema.NonEmptyString,
}) {}

export interface LiveDrillInput {
  readonly baseUrl: string;
  readonly token: Redacted.Redacted;
  readonly drillRunId: string;
  readonly rung: typeof DrillRung.Type;
  readonly host: typeof DrillHost.Type;
  readonly budgetRtoMs: number;
}

const trimTrailingSlash = (url: string): string =>
  url.endsWith("/") ? url.slice(0, -1) : url;

export const runLiveStewardDrill = Effect.fn("runLiveStewardDrill")(
  function* runLiveStewardDrill(input: LiveDrillInput) {
    const root = trimTrailingSlash(input.baseUrl);
    const http = yield* HttpClient.HttpClient;
    const startMs = yield* Clock.currentTimeMillis;

    const healthResponse = yield* http.get(`${root}/healthz`).pipe(
      Effect.mapError(
        (cause) =>
          new StewardDrillFailed({
            phase: "healthz",
            detail: `GET /healthz failed: ${String(cause)}`,
          })
      )
    );

    if (healthResponse.status !== 200) {
      return yield* new StewardDrillFailed({
        phase: "healthz",
        detail: `Expected 200 from /healthz, received ${String(healthResponse.status)}`,
      });
    }

    const api = yield* StewardApi.clientHttp(root);

    yield* api.FleetDrift({ includeClean: true }).pipe(
      Effect.matchEffect({
        onFailure: (error) =>
          Predicate.isTagged(error, "Unauthorized")
            ? Effect.void
            : Effect.fail(
                new StewardDrillFailed({
                  phase: "unauthenticated-refusal",
                  detail: `Expected Unauthorized from FleetDrift, received ${error._tag}`,
                })
              ),
        onSuccess: () =>
          Effect.fail(
            new StewardDrillFailed({
              phase: "unauthenticated-refusal",
              detail: "Unauthenticated FleetDrift query succeeded",
            })
          ),
      })
    );

    yield* api.VendorChanges({}).pipe(
      Effect.matchEffect({
        onFailure: (error) =>
          Predicate.isTagged(error, "Unauthorized")
            ? Effect.void
            : Effect.fail(
                new StewardDrillFailed({
                  phase: "unauthenticated-refusal",
                  detail: `Expected Unauthorized from VendorChanges, received ${error._tag}`,
                })
              ),
        onSuccess: () =>
          Effect.fail(
            new StewardDrillFailed({
              phase: "unauthenticated-refusal",
              detail: "Unauthenticated VendorChanges query succeeded",
            })
          ),
      })
    );

    const authOptions = {
      headers: { authorization: `Bearer ${Redacted.value(input.token)}` },
    };

    const now = yield* DateTime.now;

    const receipt = yield* api
      .RecordObservation(
        RepoId.make("acme/steward-drill"),
        {
          source: `chaos-${input.drillRunId}`,
          observedAt: now,
          baselineRef: "rat-stack@main",
          pinDrifts: [],
          metrics: {
            expiredLimitGuesses: 0,
            unregisteredLimits: 0,
            staleOpenPrs: 0,
            orphanedWorktrees: 0,
            inlineDiagnostics: 0,
          },
        },
        authOptions
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new StewardDrillFailed({
              phase: "authenticated-parity",
              detail: `RecordObservation failed: ${cause._tag}`,
            })
        )
      );

    const fleetPage = yield* api
      .FleetDrift(
        { includeClean: true },
        { ...authOptions, atLeast: receipt, take: 50 }
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new StewardDrillFailed({
              phase: "authenticated-parity",
              detail: `FleetDrift readback failed: ${cause._tag}`,
            })
        )
      );

    const endMs = yield* Clock.currentTimeMillis;
    const measuredRtoMs = Math.max(0, endMs - startMs);
    const drillId = DrillId.make(`steward:${input.rung}`);

    const drillReceipt = yield* api
      .RecordDrillResult(
        drillId,
        {
          drillRunId: input.drillRunId,
          rung: input.rung,
          host: input.host,
          measuredRtoMs,
          budgetRtoMs: input.budgetRtoMs,
          eventsReplayed: fleetPage.entries.length,
          lostEvents: 0,
          observedAt: now,
        },
        authOptions
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new StewardDrillFailed({
              phase: "rto-recording",
              detail: `RecordDrillResult failed: ${cause._tag}`,
            })
        )
      );

    const healthPage = yield* api
      .ChaosHealth(
        { alarmsOnly: false },
        { ...authOptions, atLeast: drillReceipt, take: 20 }
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new StewardDrillFailed({
              phase: "rto-recording",
              detail: `ChaosHealth readback failed: ${cause._tag}`,
            })
        )
      );

    return {
      drillId,
      measuredRtoMs,
      eventsReplayed: fleetPage.entries.length,
      chaosEntries: healthPage.entries,
    };
  },
  Effect.scoped
);
