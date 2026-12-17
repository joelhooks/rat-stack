import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect } from "effect";

import { R2CrashArchive } from "./crash-r2.js";
import { registerCrashTail } from "./crash-tail-listener.js";

export default class CrashTail extends Cloudflare.Worker<CrashTail>()(
  "MischiefCrashTail",
  {
    compatibility: { date: "2026-05-28" },
    main: import.meta.url,
    observability: {
      enabled: false,
      logs: { enabled: false, invocationLogs: false },
      traces: { enabled: false },
    },
    workersDev: false,
  },
  registerCrashTail.pipe(Effect.provide(R2CrashArchive), Effect.as({}))
) {}
