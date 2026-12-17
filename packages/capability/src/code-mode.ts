export {
  searchCatalog,
  signatureOf,
  toCatalog,
  toTypeScript,
  type Catalog,
  type CatalogEntry,
  type SearchMatch,
} from "./catalog.js";

export { projectDiscovery } from "./discovery.js";

export { SandboxDiagnostic } from "./sandbox-diagnostic-schema.js";

export { ExecuteError, ExecuteFailure } from "./execute-error.js";

export {
  ExecuteInput,
  ExecuteResult,
  SearchResult,
  toCodeMode,
  toExecuteCapability,
  type CodeModeHost,
  type CodeModeOptions,
  type DeclarationPlacement,
  type ExecuteOptions,
  type StaticSurfaceNotes,
  type CodeModeProjection,
} from "./to-code-mode.js";
