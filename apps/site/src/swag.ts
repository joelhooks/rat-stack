import {
  swagRequestMiddleware as middleware,
  swagRoutes as routes,
} from "@rat-stack/swag-server/site";
import type { SwagOptions } from "@rat-stack/swag-server/site";

import type { ContentStore } from "./content-store.js";
import { swagPage, swagWallPage } from "./swag/swag-copy.js";
import { swagPagesOf } from "./swag/swag-pages.js";

export {
  declareSwagLimit,
  siteSwag,
  type SwagOptions,
} from "@rat-stack/swag-server/site";

export { swagStack } from "@rat-stack/swag-server/stack";

export { spotCheckFor } from "@rat-stack/swag-server/swag-desk";

export {
  swagLimitsFrom,
  swagSubmitDeclaration,
  swagSubmitNamespaceId,
} from "@rat-stack/swag-server/swag-limits";

export const swagRoutes = (options: SwagOptions | undefined, hosted = true) =>
  routes(options, { swagPage, swagWallPage }, hosted);

export const swagRequestMiddleware = (
  options: SwagOptions | undefined,
  store: ContentStore["Service"]
) => middleware(options, swagPagesOf(store));
