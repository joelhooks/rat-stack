export {
  inspectMcpRequest,
  legacySessionOf,
  MODERN_MCP_VERSION,
  routeLegacyMcp,
  type JsonRpcEnvelope,
  type LegacyMcpRouter,
} from "./legacy-mcp/routing.js";

export {
  LEGACY_SESSION_HEADER,
  legacySessionFetch,
  openLegacySession,
  type StoredSession,
} from "./legacy-mcp/session.js";
