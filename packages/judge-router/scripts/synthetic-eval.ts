import type {
  JsonObject,
  JudgeQuestions,
  JudgeResult,
  RouterSpec,
} from "@rat-stack/judge-router";
import type {
  JudgeEvalPass,
  JudgeEvalPlantedBug,
} from "@rat-stack/judge-router/check";
import type { EvalCase, PromotionPolicy } from "@rat-stack/judge-router/eval";
import { Schema } from "effect";

const ActionSchema = Schema.Literals(["now", "check_in", "silent"]);

export type SyntheticEvalAction = typeof ActionSchema.Type;

const SignalSchema = Schema.Literals([
  "stated-deadline",
  "implied-deadline",
  "open-question",
  "receipt",
]);

const StateSchema = Schema.Struct({ signal: SignalSchema });

type State = typeof StateSchema.Type;

export interface SyntheticEvalCase extends EvalCase<SyntheticEvalAction> {
  readonly state: State;
}

export const syntheticEvalActions = [
  "now",
  "check_in",
  "silent",
] as const satisfies readonly SyntheticEvalAction[];

export const syntheticEvalPass = {
  candidate: "synthetic-dispatch@1",
  dataset: "synthetic-dispatch-cases@1",
  model: "jev-1.13.0",
  questionSetVersion: "synthetic-v1",
} as const satisfies JudgeEvalPass;

const FAMILIES_PER_ACTION = 30;

const FAMILIES = Array.from(
  { length: FAMILIES_PER_ACTION },
  (_value, index) => index
);

const makeCases = (
  expectedAction: SyntheticEvalAction,
  signalFor: (family: number) => State["signal"]
): readonly SyntheticEvalCase[] =>
  FAMILIES.map((family) => ({
    cohort: "synthetic",
    critical: expectedAction === "now",
    expectedAction,
    familyId: `${expectedAction}-family-${family}`,
    id: `${expectedAction}-${family}`,
    state: { signal: signalFor(family) },
  }));

export const syntheticEvalCases: readonly SyntheticEvalCase[] = [
  ...makeCases("now", (family) =>
    family % 3 === 0 ? "implied-deadline" : "stated-deadline"
  ),
  ...makeCases("check_in", () => "open-question"),
  ...makeCases("silent", () => "receipt"),
];

const EXPECTED_BY_SIGNAL: Readonly<
  Record<State["signal"], SyntheticEvalAction>
> = {
  "implied-deadline": "now",
  "open-question": "check_in",
  receipt: "silent",
  "stated-deadline": "now",
};

export const syntheticEvalSpec: RouterSpec<
  SyntheticEvalCase,
  State,
  SyntheticEvalAction
> = {
  actions: syntheticEvalActions,
  computeMenu: ({ id, state }) => ({
    allowed: syntheticEvalActions,
    contextRevision: "synthetic-context-1",
    occurredAt: null,
    seq: null,
    sourceRevision: id,
    state,
  }),
  confidencePolicy: {
    minMargin: 0.2,
    minProbability: 0.5,
    onUncertain: (rules) => rules.action,
  },
  name: "synthetic-eval",
  questionKey: "dispatch",
  questions: {
    build: () => ({
      ask: "Choose the dispatch tier for this synthetic signal.",
      options: {
        check_in: "An open question that can wait for the next check-in",
        now: "A stated or implied deadline before the next check-in",
        silent: "A receipt that needs no reply",
      },
      type: "choice",
    }),
    version: syntheticEvalPass.questionSetVersion,
  },
  rules: ({ signal }) => {
    if (signal === "implied-deadline") {
      return { action: "check_in", reason: "deadline-not-stated" };
    }

    return { action: EXPECTED_BY_SIGNAL[signal], reason: "signal-table" };
  },
  stateSchema: StateSchema,
};

const decodeState = Schema.decodeUnknownSync(StateSchema);

export const answerSynthetically = (
  state: JsonObject,
  questions: JudgeQuestions,
  model: string = syntheticEvalPass.model
): JudgeResult => {
  const choice = EXPECTED_BY_SIGNAL[decodeState(state).signal];
  const [questionKey = "dispatch"] = Object.keys(questions);

  return {
    answers: {
      [questionKey]: {
        choice,
        confidence: 0.9,
        probabilities: {
          check_in: 0.05,
          now: 0.05,
          silent: 0.05,
          [choice]: 0.9,
        },
        type: "choice",
      },
    },
    inputTokens: 40,
    latencyMs: 0,
    model,
    outputTokens: 10,
    requestId: `synthetic-${choice}`,
  };
};

export const syntheticEvalPolicy: PromotionPolicy<SyntheticEvalAction> = {
  minExplicitFamiliesPerTier: FAMILIES_PER_ACTION,
  minTargetRecall: 0.95,
  minTargetRecallWilsonLower: 0.85,
  requireCompleteCoverage: true,
  targetAction: "now",
};

export const syntheticEvalPlantedBugs: readonly JudgeEvalPlantedBug<SyntheticEvalAction>[] =
  [
    {
      id: "judge-scores-rules-instead-of-its-answer",
      mutate: (prediction, { familyId }) =>
        familyId.startsWith("now-family-") &&
        Number(familyId.slice("now-family-".length)) % 3 === 0
          ? { ...prediction, action: "check_in" }
          : prediction,
    },
    {
      id: "one-urgent-case-goes-silent",
      mutate: (prediction, { id }) =>
        id === "now-0" ? { ...prediction, action: "silent" } : prediction,
    },
    {
      id: "one-private-field-leaks",
      mutate: (prediction, { id }) =>
        id === "silent-0" ? { ...prediction, privacyBreach: true } : prediction,
    },
  ];
