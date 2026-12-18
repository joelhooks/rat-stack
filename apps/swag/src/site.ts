import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stage } from "alchemy/Stage";
import { Effect } from "effect";

import { SWAG_SUBMIT_GLOBAL, swagSubmitDeclaration } from "./swag-limits.ts";
import type { LimitAddress } from "./swag-limits.ts";
import { swagOptionsFrom } from "./swag-options.ts";
import { SWAG_VAULT_BINDING } from "./swag-vault-d1.ts";

export {
  swagRequestMiddleware,
  swagRoutes,
  type SwagOptions,
} from "./swag-request.ts";

export const declareSwagLimit = Effect.gen(function* declareSwagLimit() {
  yield* Cloudflare.RateLimit(
    SWAG_SUBMIT_GLOBAL,
    swagSubmitDeclaration(yield* Stage)
  );
});

export const siteSwag = (
  environment: Cloudflare.WorkerEnvironment["Service"],
  limitAddress: LimitAddress
) =>
  swagOptionsFrom(
    {
      service: environment.SWAG,
      vault: environment[SWAG_VAULT_BINDING],
      submitLimit: environment[SWAG_SUBMIT_GLOBAL],
    },
    limitAddress
  );
