export const forbiddenGuestGlobals = [
  "caches",
  "connect",
  "EventSource",
  "fetch",
  "WebSocket",
  "WebSocketPair",
] as const;

export type ForbiddenGuestGlobal = (typeof forbiddenGuestGlobals)[number];
