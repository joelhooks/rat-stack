import * as Cloudflare from "@alchemy.run/cloudflare";
import { Flags } from "@rat-stack/core/flags";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { siteSandbox } from "../code-mode.js";
import { liveFlagsLayer } from "../flags.js";
import { workerAssetsLayer } from "../worker-content.js";
import { legacySessionFetch } from "./session.js";
import type { StoredSession } from "./session.js";

const SESSION_KEY = "session";

const loadLegacyMcpRuntime = Effect.promise(() => import("./runtime.js"));

export const legacyMcpSandbox = (
  environment: Cloudflare.WorkerEnvironment["Service"]
) => Layer.merge(siteSandbox(environment), workerAssetsLayer);

export default class LegacyMcp extends Cloudflare.DurableObject<LegacyMcp>()(
  "LegacyMcp",
  Effect.gen(function* makeLegacyMcp() {
    const environment = yield* Cloudflare.WorkerEnvironment;

    const state = yield* Cloudflare.DurableObjectState;

    const flags = yield* Flags.pipe(Effect.provide(liveFlagsLayer));

    const { legacyMcpRuntime } = yield* loadLegacyMcpRuntime;

    const forward = yield* legacyMcpRuntime(
      legacyMcpSandbox(environment),
      flags
    );

    // @effect-diagnostics-next-line returnEffectInGen:off -- Alchemy's DurableObject contract returns the per-instance Effect.
    return legacySessionFetch({
      forward,
      storage: {
        load: state.storage.get<StoredSession>(SESSION_KEY),
        save: (stored) => state.storage.put(SESSION_KEY, stored),
      },
    });
  })
) {}
