import * as Cloudflare from "@alchemy.run/cloudflare";
import type { WorkerObservability } from "@alchemy.run/cloudflare/Workers";
import { Effect } from "effect";

import type { WorkshopBindings } from "./bindings.js";
import { workshopInitFor } from "./workshop-worker-body.js";

export {
  defineHelpDesk,
  WorkshopHelpDesk,
} from "./workshop-help/help-desk-durable-object.js";

export const defineWorkshop = <Session, R>(
  bindings: WorkshopBindings<Session> & {
    readonly assets: Effect.Effect<
      | { directory: string; htmlHandling: "none"; runWorkerFirst: boolean }
      | undefined,
      never,
      R
    >;
    readonly main: string;
    readonly observability: WorkerObservability;
  }
) => {
  const workshopWorkerInit = workshopInitFor(bindings);

  class Workshop extends Cloudflare.Worker<Workshop>()(
    "Workshop",
    Effect.gen(function* workshopProps() {
      const assets = yield* bindings.assets;

      return {
        assets,
        compatibility: { date: "2026-05-28" },
        main: bindings.main,
        observability: bindings.observability,
        routes: [
          { pattern: "ratstack.sh/tokenmaxx/mcp*", zoneName: "ratstack.sh" },
          { pattern: "ratstack.sh/tokenmaxx/rpc*", zoneName: "ratstack.sh" },
          { pattern: "ratstack.sh/tokenmaxx/api/*", zoneName: "ratstack.sh" },
          {
            pattern: "ratstack.sh/tokenmaxx/openapi.json",
            zoneName: "ratstack.sh",
          },
        ],
        workersDev: false,
      };
    }),
    workshopWorkerInit
  ) {}

  return { Workshop, workshopWorkerInit };
};
