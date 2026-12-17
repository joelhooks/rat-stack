import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Layer, Schema } from "effect";

import type { HostRule } from "./host-rule.js";
import { hostRuleProvider } from "./host-rule.js";

export type NoStoreResource = HostRule<"Cloudflare.TunnelNoStore">;

export const NoStore = Resource<NoStoreResource>("Cloudflare.TunnelNoStore");

const value = "private, no-store";

const configured = Schema.is(
  Schema.Struct({
    headers: Schema.Struct({
      "cache-control": Schema.Struct({
        operation: Schema.Literal("set"),
        value: Schema.Literal(value),
      }),
    }),
  })
);

export const noStoreProvider = Provider.effect(
  NoStore,
  hostRuleProvider({
    phase: "http_response_headers_transform",
    action: "rewrite",
    actionParameters: {
      headers: { "cache-control": { operation: "set", value } },
    },
    configured,
  })
).pipe(Layer.provide(RuntimeContext.phantom));
