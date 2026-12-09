import { swagOffline } from "@rat-stack/core/swag";
import type { SwagPage } from "@rat-stack/core/swag";
import { CitedRoute } from "@rat-stack/swag/Shelf/Qualification";
import { Effect, Option, Schema } from "effect";

import type { ContentStore } from "../content-store.js";

const isCitedRoute = Schema.is(CitedRoute);

export const swagPagesOf = (store: ContentStore["Service"]) => ({
  read: (route: string) =>
    store.read(route).pipe(
      Effect.map((page) =>
        isCitedRoute(page.routePath)
          ? Option.some<SwagPage>({
              routePath: page.routePath,
              text: [page.title, page.description, page.bodyMarkdown].join(
                "\n"
              ),
            })
          : Option.none<SwagPage>()
      ),
      Effect.catchTag("ResourceNotFound", () =>
        Effect.succeed(Option.none<SwagPage>())
      ),
      Effect.mapError(() => swagOffline())
    ),
});
