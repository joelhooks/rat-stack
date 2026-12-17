import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Layer, Schema } from "effect";

import type { HostRule } from "./host-rule.js";
import { hostRuleProvider } from "./host-rule.js";

export type CacheBypassResource = HostRule<"Cloudflare.TunnelCacheBypass">;

export const CacheBypass = Resource<CacheBypassResource>(
  "Cloudflare.TunnelCacheBypass"
);

export const cacheBypassProvider = Provider.effect(
  CacheBypass,
  hostRuleProvider({
    phase: "http_request_cache_settings",
    action: "set_cache_settings",
    actionParameters: { cache: false },
    configured: Schema.is(Schema.Struct({ cache: Schema.Literal(false) })),
  })
).pipe(Layer.provide(RuntimeContext.phantom));
