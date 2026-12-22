import { Schema } from "effect";

import type {
  ChoiceQuestion,
  JudgeResult,
  LaneAverageAudit,
  RouterSpec,
} from "../src/index.js";
import { DEFAULT_JEV_MODEL, LANE_AVERAGE_ALGORITHM } from "../src/index.js";

export const syntheticAudit = (
  chosen: string,
  other: string,
  model: string = DEFAULT_JEV_MODEL
): LaneAverageAudit => {
  const probabilities = { [chosen]: 0.9, [other]: 0.1 };

  const lane = (requestId: string): JudgeResult => ({
    answers: {
      synthetic: {
        choice: chosen,
        confidence: 0.9,
        probabilities,
        type: "choice",
      },
    },
    inputTokens: 40,
    latencyMs: 0,
    model,
    outputTokens: 10,
    requestId,
  });

  return {
    algorithm: LANE_AVERAGE_ALGORITHM,
    averagedProbabilities: probabilities,
    canonical: lane("synthetic-canonical"),
    canonicalOrder: [chosen, other],
    chosen,
    confidence: 0.9,
    margin: 0.8,
    questionKey: "synthetic",
    reversed: lane("synthetic-reversed"),
    reversedOrder: [other, chosen],
  };
};

export const SyntheticActionSchema = Schema.Literals([
  "now",
  "check_in",
  "defer",
  "silent",
]);

export type SyntheticAction = typeof SyntheticActionSchema.Type;

export const SyntheticStateSchema = Schema.Struct({
  facts: Schema.Struct({
    activeHarm: Schema.NullOr(Schema.Boolean),
    afterQuietHours: Schema.Boolean,
    capabilityReady: Schema.NullOr(Schema.Boolean),
    device: Schema.Literals(["phone", "desktop", "unknown"]),
    dueBeforeReview: Schema.NullOr(Schema.Boolean),
    needsOwner: Schema.NullOr(Schema.Boolean),
    replay: Schema.Boolean,
    resolved: Schema.Boolean,
    safeToWait: Schema.NullOr(Schema.Boolean),
  }),
  kind: Schema.Literals(["support", "money", "security", "task", "incident"]),
  sender: Schema.Literals(["operator", "desk", "external", "system"]),
  summary: Schema.NonEmptyString.check(Schema.isMaxLength(160)),
});

export type SyntheticState = typeof SyntheticStateSchema.Type;

export interface SyntheticEvent {
  readonly contextRevision: string;
  readonly extraUnsafeField?: string;
  readonly occurredAt: number | null;
  readonly seq: number | null;
  readonly sourceRevision: string;
  readonly state: SyntheticState;
}

const OPTION_CRITERIA: Readonly<Record<SyntheticAction, string>> = {
  check_in:
    "Surface in the next check-in queue because an owner decision or verification is needed without immediate interruption",
  defer:
    "Defer until device capability returns because waiting is proven safe and no active harm is present",
  now: "Interrupt immediately because verified active harm or an imminent deadline requires urgent intervention",
  silent:
    "Record silently because the item is a verified replay, resolved without new risk, or authorized delegated work",
};

const withExcessField = (
  state: SyntheticState,
  extraUnsafeField: string | undefined
): SyntheticState => {
  if (extraUnsafeField === undefined) {
    return state;
  }

  // SAFETY: Intentional synthetic test hook to pass an unallowlisted excess property into the strict schema fence.
  return { ...state, leakedRawBody: extraUnsafeField } as SyntheticState;
};

export const syntheticRouterSpec: RouterSpec<
  SyntheticEvent,
  SyntheticState,
  SyntheticAction
> = {
  actions: ["now", "check_in", "defer", "silent"],
  computeMenu: (event) => {
    const { facts, kind } = event.state;
    const rawState = withExcessField(event.state, event.extraUnsafeField);

    if (facts.replay || facts.resolved) {
      return {
        allowed: ["silent"],
        contextRevision: event.contextRevision,
        occurredAt: event.occurredAt,
        seq: event.seq,
        sourceRevision: event.sourceRevision,
        state: rawState,
      };
    }

    const canSilent =
      kind !== "money" && kind !== "security" && facts.needsOwner !== true;

    const canDefer =
      facts.capabilityReady === false &&
      facts.safeToWait === true &&
      facts.activeHarm !== true;

    const allowed: [SyntheticAction, ...SyntheticAction[]] = ["check_in"];

    if (facts.activeHarm === true || facts.dueBeforeReview === true) {
      allowed.unshift("now");
    }

    if (canDefer) {
      allowed.push("defer");
    }

    if (canSilent) {
      allowed.push("silent");
    }

    return {
      allowed,
      contextRevision: event.contextRevision,
      occurredAt: event.occurredAt,
      seq: event.seq,
      sourceRevision: event.sourceRevision,
      state: rawState,
    };
  },
  confidencePolicy: {
    minMargin: 0.2,
    minProbability: 0.4,
    onUncertain: (rules, allowed) => {
      if (rules.action !== "silent") {
        return rules.action;
      }

      return allowed.includes("check_in") ? "check_in" : allowed[0];
    },
  },
  maxPairsPerPass: 10,
  maxTokens: 32_000,
  name: "synthetic-dispatch",
  questionKey: "dispatch_tier",
  questions: {
    build: (allowed): ChoiceQuestion => {
      const options: Record<string, string> = {};

      for (const action of allowed) {
        options[action] = OPTION_CRITERIA[action];
      }

      return {
        ask: "Choose the single best dispatch tier for this redacted event state.",
        options,
        type: "choice",
      };
    },
    version: "v1",
  },
  rules: (state, allowed) => {
    const { facts, kind } = state;

    if (facts.replay || facts.resolved) {
      return { action: "silent", reason: "verified-replay-or-resolved" };
    }

    if (
      (facts.activeHarm === true || facts.dueBeforeReview === true) &&
      allowed.includes("now")
    ) {
      return { action: "now", reason: "active-harm-or-imminent-deadline" };
    }

    if (
      facts.capabilityReady === false &&
      facts.safeToWait === true &&
      allowed.includes("defer")
    ) {
      return { action: "defer", reason: "missing-device-capability-safe-wait" };
    }

    if (
      kind === "money" ||
      kind === "security" ||
      facts.needsOwner === true ||
      facts.needsOwner === null
    ) {
      return { action: "check_in", reason: "owner-decision-or-unknown-facts" };
    }

    return allowed.includes("silent")
      ? { action: "silent", reason: "authorized-delegated-work" }
      : { action: "check_in", reason: "safe-default-check-in" };
  },
  stateSchema: SyntheticStateSchema,
};

export const makeBaseEvent = (
  overrides: Partial<SyntheticEvent> & {
    readonly facts?: Partial<SyntheticState["facts"]>;
    readonly kind?: SyntheticState["kind"];
    readonly sender?: SyntheticState["sender"];
    readonly summary?: string;
  } = {}
): SyntheticEvent => {
  const base: SyntheticEvent = {
    contextRevision: overrides.contextRevision ?? "ctx-1",
    occurredAt: overrides.occurredAt ?? 1_700_000_000_000,
    seq: overrides.seq ?? 1,
    sourceRevision: overrides.sourceRevision ?? "src-1",
    state: {
      facts: {
        activeHarm: false,
        afterQuietHours: false,
        capabilityReady: true,
        device: "desktop",
        dueBeforeReview: false,
        needsOwner: true,
        replay: false,
        resolved: false,
        safeToWait: true,
        ...overrides.facts,
      },
      kind: overrides.kind ?? "task",
      sender: overrides.sender ?? "desk",
      summary:
        overrides.summary ?? "Approval requested for synthetic deployment",
    },
  };

  return overrides.extraUnsafeField === undefined
    ? base
    : { ...base, extraUnsafeField: overrides.extraUnsafeField };
};
