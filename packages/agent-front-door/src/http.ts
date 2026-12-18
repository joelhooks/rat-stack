import type { AnyCapability } from "@rat-stack/capability/contract";
import { toHttpApi } from "@rat-stack/capability/http-api";
import * as AlchemyHttp from "alchemy/Http";
import { Layer, Schema } from "effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import { apiDecodeRefusal } from "./api-refusal.js";

const RateLimited = Schema.String.annotate({
  description:
    "Rate limit exceeded for this IP or for execute globally. Retry after the number of seconds in Retry-After.",
  httpApiStatus: 429,
  identifier: "RateLimited",
}).pipe(HttpApiSchema.asText({ contentType: "text/plain" }));

export const httpSurface = <
  const Caps extends readonly [AnyCapability, ...AnyCapability[]],
>(
  origin: string,
  capabilities: Caps
) => {
  const projection = toHttpApi(new URL(origin).host, capabilities, {
    decodeRefusal: apiDecodeRefusal(origin),
    errors: [RateLimited],
    prefix: "/api",
  });

  const routes = HttpApiBuilder.layer(projection.api, {
    openapiPath: "/openapi.json",
  }).pipe(Layer.provide(projection.layer), Layer.provide(AlchemyHttp.Platform));

  return { projection, routes };
};
