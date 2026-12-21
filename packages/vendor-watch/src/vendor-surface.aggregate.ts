import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { ChangeDecided } from "./change-decided.event.ts";
import { DecideChange } from "./decide-change.command.ts";
import { RecordSnapshot } from "./record-snapshot.command.ts";
import { SurfaceChanged } from "./surface-changed.event.ts";
import { UnknownSnapshot } from "./unknown-snapshot.rejection.ts";
import {
  ChangeDecisionKind,
  computeSurfaceDiff,
  SurfaceEntry,
  SurfaceId,
} from "./values.ts";

const VendorSurfaceState = Schema.Struct({
  latestSha256: Schema.NullOr(Schema.NonEmptyString),
  knownDigests: Schema.Array(Schema.String),
  entries: Schema.Array(SurfaceEntry),
  decision: ChangeDecisionKind,
  decisionReason: Schema.NullOr(Schema.NonEmptyString),
  targetDesk: Schema.NullOr(Schema.NonEmptyString),
});

export class VendorSurface extends Domain.Aggregate(
  "VendorSurface",
  {
    id: SurfaceId,
    state: VendorSurfaceState,
    initial: {
      latestSha256: null,
      knownDigests: [],
      entries: [],
      decision: "pending",
      decisionReason: null,
      targetDesk: null,
    },
    commands: [RecordSnapshot, DecideChange],
    decide: {
      RecordSnapshot: (state, command) => {
        if (state.latestSha256 === command.contentSha256) {
          return [];
        }

        const diff = computeSurfaceDiff(state.entries, command.entries);

        return [
          new SurfaceChanged({
            kind: command.kind,
            sourceUrl: command.sourceUrl,
            previousSha256: state.latestSha256,
            contentSha256: command.contentSha256,
            entries: command.entries,
            diff,
            observedAt: command.observedAt,
          }),
        ];
      },
      DecideChange: (state, command) => {
        if (!state.knownDigests.includes(command.contentSha256)) {
          return new UnknownSnapshot({
            requestedSha256: command.contentSha256,
          });
        }

        if (
          state.latestSha256 === command.contentSha256 &&
          state.decision === command.decision &&
          state.decisionReason === command.reason &&
          state.targetDesk === command.targetDesk
        ) {
          return [];
        }

        return [
          new ChangeDecided({
            contentSha256: command.contentSha256,
            decision: command.decision,
            reason: command.reason,
            targetDesk: command.targetDesk,
            decidedAt: command.decidedAt,
          }),
        ];
      },
    },
    evolve: {
      SurfaceChanged: (state, event) => ({
        latestSha256: event.contentSha256,
        knownDigests: state.knownDigests.includes(event.contentSha256)
          ? state.knownDigests
          : [...state.knownDigests, event.contentSha256],
        entries: event.entries,
        decision: "pending" as const,
        decisionReason: null,
        targetDesk: null,
      }),
      ChangeDecided: (state, event) =>
        state.latestSha256 === event.contentSha256
          ? {
              ...state,
              decision: event.decision,
              decisionReason: event.reason,
              targetDesk: event.targetDesk,
            }
          : state,
    },
  },
  {
    description:
      "Authoritative event log of external vendor API, MCP, and docs surface changes and operator triage decisions.",
  }
) {}
