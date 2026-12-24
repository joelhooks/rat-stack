export {
  UNCAPTURED_MCP_TOOLS,
  UNCAPTURED_PATHS,
  captureWith,
  withEventCapture,
} from "./capture.js";

export type { CaptureOptions } from "./capture.js";

export { VisitorSalt } from "./visitor-salt.js";

export {
  CAPTURED_QUERY_KEYS,
  capturedQuery,
  maskedPath,
  referrerOf,
} from "./request-facts.js";

export {
  GEO_LABEL_KEYS,
  NEVER_CAPTURED_GEO_KEYS,
  requestGeoOf,
} from "./request-geo.js";

export type { GeoOptions } from "./request-geo.js";

export { RequestBodySchema } from "./schemas.js";

export type { RequestBody } from "./schemas.js";

export {
  VISITOR_COOKIE,
  identitySalt,
  resolveVisitor,
  saltedHash,
} from "./visitor.js";

export type { Visitor, VisitorInput } from "./visitor.js";
