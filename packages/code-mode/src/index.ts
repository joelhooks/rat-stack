export {
  searchCatalog,
  signatureOf,
  toCatalog,
  toTypeScript,
  projectDiscovery,
  ExecuteError,
  ExecuteFailure,
  ExecuteInput,
  ExecuteResult,
  SearchResult,
  toCodeMode,
  toExecuteCapability,
  type Catalog,
  type CatalogEntry,
  type SearchMatch,
  type CodeModeHost,
  type CodeModeOptions,
  type DeclarationPlacement,
  type ExecuteOptions,
  type StaticSurfaceNotes,
  type CodeModeProjection,
} from "@rat-stack/capability/code-mode";

export {
  CodeModeAdmission,
  withAdmission,
  defaultWindow,
  admissionMachine,
  openAdmissionWindow,
  type AdmissionPort,
  type Attempt,
  type RunExit,
} from "@rat-stack/capability/code-mode/admission";

export {
  verifyAuthorityProfile,
  verifyAuthorityVectors,
  verifyVerdictVectors,
  assessEvidenceCompleteness,
  evaluateAuthorityPure,
  evaluateVerdictVector,
} from "@rat-stack/capability/conformance";

export {
  Sandbox,
  SandboxDiagnostic,
  SandboxError,
  diagnosticLedger,
  invokeFailure,
  type SandboxLimits,
  type Invoke,
  type InvokeOutcome,
  type SandboxRun,
  type WireOutcome,
} from "@rat-stack/capability/sandbox";

export { resolveLimits } from "@rat-stack/capability/sandbox-port";
