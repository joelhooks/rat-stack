export const SWAG_PRIVATE_PATHS: ReadonlySet<string> = new Set([
  "/swag",
  "/api/requestSwag",
  "/api/swagRequest",
]);

export const PRIVATE_INCIDENT_PATHS: ReadonlySet<string> = new Set([
  ...SWAG_PRIVATE_PATHS,
  "/mcp",
]);
