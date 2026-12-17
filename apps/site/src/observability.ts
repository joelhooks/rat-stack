import { requestIncidents } from "@rat-stack/observability";

import { PRIVATE_INCIDENT_PATHS } from "./private-paths.js";

export {
  observeRequestLog,
  privateObservability,
  privateTelemetry,
  silentObservability,
  traceObservability,
  traceSettings,
} from "@rat-stack/observability";

export const { logRequestIncident, observeRequestIncidents } = requestIncidents(
  PRIVATE_INCIDENT_PATHS
);
