import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  LEGACY_SESSION_HEADER,
  legacySessionFetch,
} from "@rat-stack/capability/legacy-mcp";
import type {
  LegacyMcpRouter,
  StoredSession,
} from "@rat-stack/capability/legacy-mcp";
import type { Stage } from "alchemy";
import { retain } from "alchemy/RemovalPolicy";
import { Effect } from "effect";
import type { Scope } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const SESSION_KEY = "session";

export const defineLegacyMcp = (
  makeForward: Effect.Effect<
    (request: Request) => Effect.Effect<Response>,
    never,
    | Cloudflare.WorkerEnvironment
    | Scope.Scope
    | Cloudflare.Worker
    | Cloudflare.Providers
    | Stage
  >
) => {
  class LegacyMcp extends Cloudflare.DurableObject<LegacyMcp>()(
    "LegacyMcp",
    Effect.gen(function* makeLegacyMcp() {
      const state = yield* Cloudflare.DurableObjectState;
      const forward = yield* makeForward;

      // @effect-diagnostics-next-line returnEffectInGen:off -- Alchemy's DurableObject contract returns the per-instance Effect.
      return legacySessionFetch({
        forward,
        storage: {
          load: state.storage.get<StoredSession>(SESSION_KEY),
          save: (stored) => state.storage.put(SESSION_KEY, stored),
        },
      });
    })
  ) {}

  return Effect.gen(function* bindLegacyMcp() {
    const legacyMcp = yield* LegacyMcp;

    return {
      forward: (session, request) => {
        const headers = new Headers(request.headers);
        headers.set(LEGACY_SESSION_HEADER, session);

        return legacyMcp
          .getByName(session)
          .fetch(HttpServerRequest.fromWeb(new Request(request, { headers })))
          .pipe(
            Effect.map((response) => HttpServerResponse.toWeb(response)),
            Effect.orDie
          );
      },
    } satisfies LegacyMcpRouter;
  });
};

export const agentLimitIds = (stage: string, blockStart: number) =>
  stage === "prod"
    ? { API_PER_IP: 1001, EXECUTE_GLOBAL: 1002, EXECUTE_PER_IP: 1003 }
    : {
        API_PER_IP: blockStart + 1,
        EXECUTE_GLOBAL: blockStart + 2,
        EXECUTE_PER_IP: blockStart + 3,
      };

export type AgentLimitName = keyof ReturnType<typeof agentLimitIds>;

export const declareAgentLimits = Effect.fn("declareAgentLimits")(
  function* declareAgentLimits(namespaceIds: ReturnType<typeof agentLimitIds>) {
    const stageRateLimits = {
      API_PER_IP: {
        namespaceId: namespaceIds.API_PER_IP,
        simple: { limit: 120, period: 60 },
      },
      EXECUTE_GLOBAL: {
        namespaceId: namespaceIds.EXECUTE_GLOBAL,
        simple: { limit: 300, period: 60 },
      },
      EXECUTE_PER_IP: {
        namespaceId: namespaceIds.EXECUTE_PER_IP,
        simple: { limit: 6, period: 60 },
      },
    } as const;

    yield* Cloudflare.RateLimit("API_PER_IP", stageRateLimits.API_PER_IP);
    yield* Cloudflare.RateLimit(
      "EXECUTE_GLOBAL",
      stageRateLimits.EXECUTE_GLOBAL
    );
    yield* Cloudflare.RateLimit(
      "EXECUTE_PER_IP",
      stageRateLimits.EXECUTE_PER_IP
    );
  }
);

export const declareDnsAid = Effect.fn("declareDnsAid")(function* declareDnsAid(
  zone: Effect.Success<ReturnType<typeof Cloudflare.Zone.Zone>>,
  domain: string,
  agent: string
) {
  const dnsAidService = (
    id: string,
    name:
      | `_a2a._agents.${string}`
      | `_index._agents.${string}`
      | `_mcp._agents.${string}`
  ) =>
    Cloudflare.DNS.Record(id, {
      content: {
        priority: 1,
        target: `${domain}.`,
        value: 'mandatory="alpn,port" alpn="h2" port="443"',
      },
      name,
      ttl: 3600,
      type: "SVCB",
      zoneId: zone.zoneId,
    }).pipe(
      // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- This fixed ratstack.sh discovery record is shared with production in every main Stack stage.
      retain()
    );

  yield* dnsAidService("DnsAidIndexSvcb", `_index._agents.${domain}`);
  yield* dnsAidService("DnsAidA2aSvcb", `_a2a._agents.${domain}`);
  yield* dnsAidService("DnsAidMcpSvcb", `_mcp._agents.${domain}`);
  yield* Cloudflare.DNS.Record("DnsAidIndexTxt", {
    content: `"agents=${agent}:mcp,${agent}:a2a"`,
    name: `_index._agents.${domain}`,
    ttl: 3600,
    type: "TXT",
    zoneId: zone.zoneId,
  }).pipe(
    // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- This fixed ratstack.sh discovery record is shared with production in every main Stack stage.
    retain()
  );
});
