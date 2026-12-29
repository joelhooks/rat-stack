import { Effect } from "effect";

import { respond } from "./response.js";

export const disabledNewsRequest: (
  request: Request
) => Effect.Effect<Response> = Effect.fn("CreatorNews.disabled")(
  (request: Request) =>
    Effect.succeed(respond(request, 503, "News is unavailable"))
);
