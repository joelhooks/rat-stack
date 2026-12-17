import type { Tunnel } from "@alchemy.run/cloudflare";
import { Effect, Schema } from "effect";

export interface TunnelRoute {
  readonly blockedPaths: readonly string[];
  readonly hostname: string;
  readonly origin: string;
  readonly path: string;
  readonly publishHealth?: boolean;
  readonly noStore?: boolean;
}

export class InvalidTunnelRoute extends Schema.TaggedError<
  InvalidTunnelRoute,
  { readonly brand: unique symbol }
>()("InvalidTunnelRoute", {
  zone: Schema.String,
  field: Schema.Literals(["hostname", "origin", "path", "blockedPaths"]),
}) {
  override get message() {
    const remedies = {
      hostname:
        "The tunnel must serve one host within its zone. Fix: set `hostname` to a lowercase subdomain without wildcards.",
      origin:
        "The tunnel may expose only a loopback service. Fix: set `origin` to a bare HTTP origin such as `http://127.0.0.1:4190`.",
      path: "An unrestricted rule could expose other routes. Fix: set `path` to an anchored literal prefix ending in a slash, such as `^/api/`.",
      blockedPaths:
        "A malformed block can leave a route public. Fix: use anchored literal prefixes such as `^/api/private` in `blockedPaths`.",
    };

    return `Invalid tunnel ${this.field} for ${this.zone}. ${remedies[this.field]}`;
  }
}

const validLabel = Schema.is(
  Schema.String.check(
    Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u)
  )
);

const validPrefix = Schema.is(
  Schema.String.check(Schema.isPattern(/^\^(?:\/[a-zA-Z0-9_-]+)+\/?$/u))
);

export const tunnelIngress = Effect.fn("TunnelDomain.ingress")(
  function* ingress(
    zone: string,
    { blockedPaths, hostname, path, origin, publishHealth = false }: TunnelRoute
  ) {
    if (
      !hostname.endsWith(`.${zone}`) ||
      hostname.length > 253 ||
      !hostname.split(".").every(validLabel)
    ) {
      return yield* new InvalidTunnelRoute({ zone, field: "hostname" });
    }

    const url = URL.parse(origin);

    if (
      !url ||
      url.origin !== origin ||
      url.protocol !== "http:" ||
      !(url.hostname === "127.0.0.1" || url.hostname === "[::1]")
    ) {
      return yield* new InvalidTunnelRoute({ zone, field: "origin" });
    }

    if (!validPrefix(path) || !path.endsWith("/")) {
      return yield* new InvalidTunnelRoute({ zone, field: "path" });
    }

    if (!blockedPaths.every(validPrefix)) {
      return yield* new InvalidTunnelRoute({ zone, field: "blockedPaths" });
    }

    const blocked = blockedPaths.map((prefix) => ({
      hostname,
      path: prefix,
      service: "http_status:404",
    }));

    const health = publishHealth
      ? [{ hostname, path: "^/health$", service: origin }]
      : [];

    const rules: Tunnel.ConfigurationProps["ingress"] = [
      ...blocked,
      ...health,
      { hostname, path, service: origin },
      { service: "http_status:404" },
    ];

    return rules;
  }
);
