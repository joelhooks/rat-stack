import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import { Effect, Layer } from "effect";

import { CacheBypass, cacheBypassProvider } from "./cache-bypass.js";
import type { TunnelRoute } from "./ingress.js";
import { tunnelIngress } from "./ingress.js";
import { NoStore, noStoreProvider } from "./no-store.js";
import { RemoteTunnel, remoteTunnelProvider } from "./remote-tunnel.js";

export type { TunnelRoute } from "./ingress.js";

export { tunnelIngress } from "./ingress.js";

export { RemoteTunnel, remoteTunnelProvider } from "./remote-tunnel.js";

interface TunnelDomainResources {
  readonly cache: Effect.Success<ReturnType<typeof CacheBypass>>;
  readonly configuration: Cloudflare.Tunnel.Configuration;
  readonly noStore?: Effect.Success<ReturnType<typeof NoStore>>;
  readonly record: Cloudflare.DNS.Record;
  readonly tunnel: Effect.Success<ReturnType<typeof RemoteTunnel>>;
}

export const tunnelProviders = Layer.mergeAll(
  remoteTunnelProvider,
  cacheBypassProvider,
  noStoreProvider
);

export const tunnelDomain = Effect.fn("TunnelDomain.declare")(function* declare(
  id: string,
  zone: string,
  route: TunnelRoute
) {
  const ingress = yield* tunnelIngress(zone, route);

  const tunnel = yield* RemoteTunnel(`${id}Tunnel`, {
    name: route.hostname,
    configSrc: "cloudflare",
  });

  const configuration = yield* Cloudflare.Tunnel.Configuration(`${id}Ingress`, {
    tunnelId: tunnel.tunnelId,
    ingress,
  });

  const cache = yield* CacheBypass(`${id}Cache`, {
    hostname: route.hostname,
    zoneId: Cloudflare.Zone.Zone.lookup({ name: zone }).zoneId,
  });

  const noStore =
    route.noStore === true
      ? yield* NoStore(`${id}NoStore`, {
          hostname: route.hostname,
          zoneId: cache.zoneId,
        })
      : undefined;

  const record = yield* Cloudflare.DNS.Record(`${id}Dns`, {
    zoneId: noStore?.zoneId ?? cache.zoneId,
    name: route.hostname,
    type: "CNAME",
    content: Output.interpolate`${configuration.tunnelId}.cfargotunnel.com`,
    proxied: true,
  });

  const resources: TunnelDomainResources = {
    tunnel,
    configuration,
    cache,
    record,
  };

  return noStore ? { ...resources, noStore } : resources;
});
