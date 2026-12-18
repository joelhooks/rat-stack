export { CallWatch, type Around, type CallWatchService } from "./call-watch.js";

export {
  ActorWatch,
  watchActor,
  type ActorEvent,
  type ActorSnapshot,
  type ActorWatchService,
  type WatchableActor,
} from "./actor-watch.js";

export {
  defineContract,
  failureSchemaOf,
  type Annotations,
  type AnyCapability,
  type AnyContract,
  type ApprovalRequirement,
  type AuthorizationRequirement,
  type Capability,
  type Contract,
  type ContractFailureOf,
  type ContractOf,
  type DefineContractOptions,
  type FailureOf,
  type FailureSchemaOf,
  type HttpMethod,
  type HttpRoute,
  type HttpRouteOf,
  type InputOf,
  type InputSchema,
  type NameOf,
  type OutputOf,
  type PathParamNames,
  type PlainSchema,
  type RequirementsOf,
  type RouteParamsCheck,
} from "./contract.js";

export {
  cartridge,
  composeCartridges,
  type CartridgePlan,
} from "./compose-cartridges.js";

export { aroundHandlers, implement } from "./implement.js";

export { Approval, ApprovalDenied, type ApprovalService } from "./approval.js";

export {
  searchCatalog,
  signatureOf,
  toCatalog,
  toTypeScript,
  type Catalog,
  type CatalogEntry,
  type SearchMatch,
} from "./catalog.js";

export {
  Sandbox,
  SandboxError,
  SandboxDiagnostic,
  type Invoke,
  type InvokeOutcome,
  type SandboxRun,
  type SandboxLimits,
} from "./sandbox-service.js";

export { layerSubprocess, type SubprocessOptions } from "./subprocess-layer.js";

export {
  ExecuteInput,
  ExecuteResult,
  SearchResult,
  toCodeMode,
  invokerFor,
  toExecuteCapability,
  type CodeModeHost,
  type CodeModeOptions,
  type CodeModeProjection,
  type DeclarationPlacement,
  type ExecuteOptions,
  type StaticSurfaceNotes,
} from "./to-code-mode.js";

export { ExecuteError, ExecuteFailure } from "./execute-error.js";

export { toCommand, type ToCommandOptions } from "./to-command.js";

export { wireFailureSchema } from "./wire-failure.js";

export {
  GROUP as HTTP_API_GROUP,
  toHttpApi,
  type HttpApiProjection,
  type HttpApiProjectionOptions,
  type AnyHttpProvide,
  type CheckedHook,
  type CheckedHooks,
  type FailureMembers,
  type HttpProvide,
  type HttpProvideFailure,
  type MiddlewareOf,
  type ProvideMiddleware,
} from "./to-http-api.js";

export {
  toToolkit,
  type ToolkitProjection,
  type ToolsOf,
} from "./to-toolkit.js";

export { toRpc, type ContractsOf, type RpcProjection } from "./to-rpc.js";

export {
  toRpcGroup,
  type RpcGroupProjection,
  type RpcOf,
  type RpcsOf,
} from "./to-rpc-group.js";

export {
  Authorize,
  AuthorizationDenied,
  type AuthorizationRequest,
  type AuthorizationSpec,
  type AuthorizeService,
} from "./authorize.js";

export {
  PrincipalKind,
  TrustTier,
  ResourceKind,
  ActionClass,
  SurfaceKind,
  AuthorityVerdict,
  AuthorityInput,
  AuthorityVector,
  AuthorityVectors,
  evaluateAuthority,
  verifyAuthorityPdp,
  type AuthorityFacts,
  type AuthorityCase,
  type Verdict,
  type AuthorityPdp,
  type AuthorityMismatch,
} from "./authority-matrix.js";
