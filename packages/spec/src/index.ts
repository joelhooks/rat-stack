export { EmptyTrace } from "./empty-trace.js";

export {
  checkGuardMutations,
  MutationNotApplied,
  MutationReportSchema,
} from "./guard-mutator.js";

export type { GuardMutation, MutationReport } from "./guard-mutator.js";

export { UnmappedAction } from "./unmapped-action.js";

export { TraceDivergence } from "./trace-divergence.js";

export { makeBarrier, replayTrace } from "./replay.js";

export type { TraceDriver } from "./replay.js";

export {
  Checked,
  CounterexampleSchema,
  NotCheckedSchema,
  ProofOutcomeSchema,
  Proved,
  SpecOutcomeSchema,
  TraceStepSchema,
  Unproved,
} from "./schema.js";

export type {
  Counterexample,
  NotChecked,
  ProofOutcome,
  ProofRun,
  SpecOutcome,
  SpecRun,
  TraceStep,
} from "./schema.js";

export { ProofChecker } from "./proof-checker.js";

export { SpecChecker } from "./service.js";

export {
  SpecLedgerFailure,
  SpecLedgerReport,
  specLedgerLinks,
  verifySpecLedger,
} from "./ledger.js";

export {
  buildEpistemicTelemetry,
  EpistemicTelemetryReport,
} from "./telemetry.js";

export { spockLayer } from "./spock.js";

export {
  TraceChecker,
  TraceCoverageSchema,
  TraceDiverged,
  TraceMatched,
  TraceOutcomeSchema,
} from "./trace-checker.js";

export type { TraceCoverage, TraceOutcome, TraceRun } from "./trace-checker.js";

export {
  TraceGenerator,
  TraceGenerated,
  TraceGenOutcomeSchema,
  GeneratedTraceSchema,
} from "./trace-generator.js";

export type {
  GeneratedTrace,
  TraceGenOutcome,
  TraceGenRun,
} from "./trace-generator.js";

export { shrinkFailingPrefix } from "./shrink-failing-prefix.js";
