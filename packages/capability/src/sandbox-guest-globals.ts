export const forbiddenGuestGlobals = [
  "addEventListener",
  "Atomics",
  "Cache",
  "caches",
  "CacheStorage",
  "Cloudflare",
  "connect",
  "dispatchEvent",
  "EventSource",
  "fetch",
  "Navigator",
  "navigator",
  "performance",
  "removeEventListener",
  "reportError",
  "scheduler",
  "SharedArrayBuffer",
  "WebAssembly",
  "WebSocket",
  "WebSocketPair",
] as const;

export type ForbiddenGuestGlobal = (typeof forbiddenGuestGlobals)[number];
