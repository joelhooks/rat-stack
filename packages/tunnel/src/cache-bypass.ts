import type { CloudflareOpContext } from "@distilled.cloud/cloudflare";
import * as Rulesets from "@distilled.cloud/cloudflare/rulesets";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Layer, Option, Predicate, Schema } from "effect";

const phase = "http_request_cache_settings";

export interface CacheBypassProps {
  readonly hostname: string;
  readonly zoneId: string;
}

export interface CacheBypassAttributes {
  readonly configured: boolean;
  readonly ruleId: string;
  readonly rulesetId: string;
  readonly zoneId: string;
}

export type CacheBypassResource = Resource<
  "Cloudflare.TunnelCacheBypass",
  CacheBypassProps,
  CacheBypassAttributes
>;

export const CacheBypass = Resource<CacheBypassResource>(
  "Cloudflare.TunnelCacheBypass"
);

class CacheBypassUnconfirmed extends Schema.TaggedError<
  CacheBypassUnconfirmed,
  { readonly brand: unique symbol }
>()("CacheBypassUnconfirmed", { hostname: Schema.String }) {
  override get message() {
    return `Cloudflare did not confirm the cache bypass for ${this.hostname}. DNS must not publish without it. Fix: verify the host's Cache Rule in Cloudflare and rerun the plan.`;
  }
}

const ruleFor = (hostname: string, instanceId: string) => ({
  action: "set_cache_settings",
  actionParameters: { cache: false },
  enabled: true,
  expression: `http.host eq "${hostname}"`,
  ref: `rat_stack_tunnel_${instanceId}`,
});

const bypassConfigured = Schema.is(
  Schema.Struct({ cache: Schema.Literal(false) })
);

const readRule = (
  phaseEntry: Rulesets.GetPhasResponse,
  { hostname, zoneId }: CacheBypassProps,
  instanceId: string
) => {
  const desired = ruleFor(hostname, instanceId);
  const rule = phaseEntry.rules?.find((row) => row.ref === desired.ref);

  if (Predicate.isNullish(rule?.id) || rule.id === "") {
    return Option.none<CacheBypassAttributes>();
  }

  const configured =
    rule.action === desired.action &&
    rule.expression === desired.expression &&
    rule.enabled === desired.enabled &&
    bypassConfigured(rule.actionParameters);

  return Option.some({
    configured,
    ruleId: rule.id,
    rulesetId: phaseEntry.id,
    zoneId,
  });
};

export const cacheBypassProvider = Provider.effect(
  CacheBypass,
  Effect.gen(function* provider() {
    const api = yield* Effect.context<CloudflareOpContext>();

    const readPhase = Effect.fn("TunnelCacheBypass.readPhase")(
      function* readPhase(
        zoneId: string
      ): Effect.fn.Return<
        Option.Option<Rulesets.GetPhasResponse>,
        Rulesets.GetPhasForZoneError
      > {
        return yield* Rulesets.getPhasForZone({
          rulesetPhase: phase,
          zoneId,
        }).pipe(
          Effect.provideContext(api),
          Effect.asSome,
          Effect.catchTag("RulesetNotFound", () => Effect.succeedNone)
        );
      }
    );

    return {
      stables: ["zoneId"],
      read: Effect.fn("TunnelCacheBypass.read")(function* read({
        instanceId,
        olds,
      }) {
        const entry = yield* readPhase(olds.zoneId);

        return entry.pipe(
          Option.flatMap((value) => readRule(value, olds, instanceId)),
          Option.getOrUndefined
        );
      }),
      diff: Effect.fn("TunnelCacheBypass.diff")(({ olds, news, output }) => {
        if (isResolved(news) && news.zoneId !== olds.zoneId) {
          return Effect.succeed({ action: "replace" } as const);
        }

        if (
          (isResolved(news) && news.hostname !== olds.hostname) ||
          output?.configured === false
        ) {
          return Effect.succeed({ action: "update" } as const);
        }

        return Effect.void;
      }),
      reconcile: Effect.fn("TunnelCacheBypass.reconcile")(function* reconcile({
        instanceId,
        news,
      }) {
        const { hostname, zoneId } = news;
        const entry = yield* readPhase(zoneId);
        const desired = ruleFor(hostname, instanceId);

        if (Option.isNone(entry)) {
          yield* Rulesets.createRulesetForZone({
            zoneId,
            kind: "zone",
            name: "default",
            phase,
            rules: [desired],
          }).pipe(Effect.provideContext(api));
        } else {
          const existing = readRule(entry.value, news, instanceId);

          if (Option.isNone(existing)) {
            yield* Rulesets.createRuleForZone({
              zoneId,
              rulesetId: entry.value.id,
              body: desired,
            }).pipe(Effect.provideContext(api));
          } else if (existing.value.configured) {
            return existing.value;
          } else {
            yield* Rulesets.patchRuleForZone({
              zoneId,
              rulesetId: existing.value.rulesetId,
              ruleId: existing.value.ruleId,
              body: { ...desired, position: { after: "" } },
            }).pipe(Effect.provideContext(api));
          }
        }

        const updated = yield* readPhase(zoneId);

        const observed = updated.pipe(
          Option.flatMap((value) => readRule(value, news, instanceId))
        );

        if (Option.isNone(observed) || !observed.value.configured) {
          return yield* new CacheBypassUnconfirmed({ hostname });
        }

        return observed.value;
      }),
      delete: Effect.fn("TunnelCacheBypass.delete")(function* remove({
        instanceId,
        olds,
        output,
      }) {
        const entry = yield* readPhase(output.zoneId);

        const owned = entry.pipe(
          Option.flatMap((value) => readRule(value, olds, instanceId))
        );

        if (Option.isSome(owned) && owned.value.ruleId === output.ruleId) {
          yield* Rulesets.deleteRuleForZone({
            zoneId: output.zoneId,
            rulesetId: owned.value.rulesetId,
            ruleId: owned.value.ruleId,
          }).pipe(
            Effect.provideContext(api),
            Effect.catchTag("RulesetRuleNotFound", () => Effect.void)
          );
        }
      }),
    };
  })
).pipe(Layer.provide(RuntimeContext.phantom));
