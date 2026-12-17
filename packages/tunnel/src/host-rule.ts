import type { CloudflareOpContext } from "@distilled.cloud/cloudflare";
import * as Rulesets from "@distilled.cloud/cloudflare/rulesets";
import { isResolved } from "alchemy/Diff";
import type * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import { Effect, Option, Predicate, Schema } from "effect";

import { implicitRef, legacyBypass } from "./legacy-bypass.js";

export interface HostRuleProps {
  readonly hostname: string;
  readonly zoneId: string;
}

export interface HostRuleAttributes {
  readonly configured: boolean;
  readonly ruleId: string;
  readonly rulesetId: string;
  readonly zoneId: string;
}

export type HostRule<Type extends string> = Resource<
  Type,
  HostRuleProps,
  HostRuleAttributes
>;

interface RuleSpec {
  readonly phase:
    | "http_request_cache_settings"
    | "http_response_headers_transform";
  readonly action: "rewrite" | "set_cache_settings";
  readonly actionParameters:
    | Rulesets.CreateRequestRulesItemSetCacheSettingsRuleActionParameters
    | Rulesets.CreateRequestRulesItemRewriteRuleActionParameters;
  readonly configured: (
    parameters: Rulesets.PhasesGetResultRulesItem["actionParameters"]
  ) => boolean;
}

class TunnelRuleUnconfirmed extends Schema.TaggedError<
  TunnelRuleUnconfirmed,
  { readonly brand: unique symbol }
>()("TunnelRuleUnconfirmed", {
  hostname: Schema.String,
  phase: Schema.String,
}) {
  override get message() {
    return `Cloudflare did not confirm the tunnel rule for ${this.hostname} in ${this.phase}. DNS must not publish without it. Fix: verify the rule in Cloudflare and rerun the plan.`;
  }
}

const ruleFor = (spec: RuleSpec, hostname: string, instanceId: string) => ({
  action: spec.action,
  actionParameters: spec.actionParameters,
  enabled: true,
  expression: `http.host eq "${hostname}"`,
  ref: `rat_stack_tunnel_${instanceId}`,
});

const readRule = (
  spec: RuleSpec,
  phaseEntry: Rulesets.GetPhasResponse,
  { hostname, zoneId }: HostRuleProps,
  instanceId: string,
  saved: HostRuleAttributes | undefined
) => {
  const desired = ruleFor(spec, hostname, instanceId);

  const rule = phaseEntry.rules?.find((row) => {
    if (!saved) {
      return row.ref === desired.ref;
    }

    return (
      saved.zoneId === zoneId &&
      saved.rulesetId === phaseEntry.id &&
      saved.ruleId === row.id &&
      (implicitRef(row) || row.ref === desired.ref)
    );
  });

  if (Predicate.isNullish(rule?.id) || rule.id === "") {
    return Option.none<HostRuleAttributes>();
  }

  const configured =
    rule.action === desired.action &&
    rule.expression === desired.expression &&
    rule.enabled === desired.enabled &&
    spec.configured(rule.actionParameters);

  return Option.some({
    configured,
    ruleId: rule.id,
    rulesetId: phaseEntry.id,
    zoneId,
  });
};

export const hostRuleProvider = Effect.fnUntraced(function* provider(
  spec: RuleSpec
): Effect.fn.Return<
  Pick<
    Provider.ProviderServiceInput<HostRule<string>>,
    "read" | "diff" | "stables" | "reconcile" | "delete"
  >,
  never,
  CloudflareOpContext
> {
  const api = yield* Effect.context<CloudflareOpContext>();
  const { phase } = spec;

  const readPhase = Effect.fn("TunnelRule.readPhase")(function* readPhase(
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
  });

  const migrating = (output: HostRuleAttributes | undefined) =>
    phase === "http_request_cache_settings" &&
    output !== undefined &&
    !("ruleId" in output);

  return {
    stables: ["zoneId"],
    read: Effect.fn("TunnelRule.read")(function* read({
      instanceId,
      olds,
      output,
    }) {
      const entry = yield* readPhase(olds.zoneId);

      return entry.pipe(
        Option.flatMap((value) =>
          readRule(spec, value, olds, instanceId, output)
        ),
        Option.getOrUndefined
      );
    }),
    diff: Effect.fn("TunnelRule.diff")(function* diff({
      instanceId,
      olds,
      news,
      output,
    }) {
      if (migrating(output)) {
        if (isResolved(news)) {
          const entry = yield* readPhase(news.zoneId);
          yield* legacyBypass(
            output,
            news,
            entry,
            ruleFor(spec, news.hostname, instanceId).ref
          );
        }

        return { action: "update" } as const;
      }

      if (isResolved(news) && news.zoneId !== olds.zoneId) {
        return { action: "replace" } as const;
      }

      if (
        (isResolved(news) && news.hostname !== olds.hostname) ||
        output?.configured === false
      ) {
        return { action: "update" } as const;
      }

      return yield* Effect.void;
    }),
    reconcile: Effect.fn("TunnelRule.reconcile")(function* reconcile({
      instanceId,
      news,
      output,
    }) {
      const { hostname, zoneId } = news;
      const entry = yield* readPhase(zoneId);
      const desired = ruleFor(spec, hostname, instanceId);

      const existing = migrating(output)
        ? Option.some(yield* legacyBypass(output, news, entry, desired.ref))
        : entry.pipe(
            Option.flatMap((value) =>
              readRule(spec, value, news, instanceId, output)
            )
          );

      if (output && Option.isNone(existing)) {
        return yield* new TunnelRuleUnconfirmed({ hostname, phase });
      }

      if (Option.isNone(entry)) {
        yield* Rulesets.createRulesetForZone({
          zoneId,
          kind: "zone",
          name: "default",
          phase,
          rules: [desired],
        }).pipe(Effect.provideContext(api));
      } else if (Option.isNone(existing)) {
        yield* Rulesets.createRuleForZone({
          zoneId,
          rulesetId: entry.value.id,
          body: desired,
        }).pipe(Effect.provideContext(api));
      } else if (existing.value.configured) {
        return existing.value;
      } else {
        const after = entry.value.rules.at(-1)?.id;
        const { ref, ...settings } = desired;

        const live = entry.value.rules.find(
          (rule) => rule.id === existing.value.ruleId
        );

        const patch =
          !migrating(output) && live?.ref === ref && !implicitRef(live)
            ? desired
            : settings;

        const body =
          Predicate.isNullish(after) ||
          after === "" ||
          after === existing.value.ruleId
            ? patch
            : { ...patch, position: { after } };

        yield* Rulesets.patchRuleForZone({
          zoneId,
          rulesetId: existing.value.rulesetId,
          ruleId: existing.value.ruleId,
          body,
        }).pipe(Effect.provideContext(api));
      }

      const updated = yield* readPhase(zoneId);

      const observed = updated.pipe(
        Option.flatMap((value) =>
          readRule(
            spec,
            value,
            news,
            instanceId,
            Option.getOrUndefined(existing)
          )
        )
      );

      if (
        Option.isNone(observed) ||
        !observed.value.configured ||
        (Option.isSome(existing) &&
          observed.value.ruleId !== existing.value.ruleId)
      ) {
        return yield* new TunnelRuleUnconfirmed({ hostname, phase });
      }

      return observed.value;
    }),
    delete: Effect.fn("TunnelRule.delete")(function* remove({
      instanceId,
      olds,
      output,
    }) {
      const entry = yield* readPhase(output.zoneId);

      const owned = entry.pipe(
        Option.flatMap((value) =>
          readRule(spec, value, olds, instanceId, output)
        )
      );

      if (
        Option.isSome(owned) &&
        owned.value.ruleId === output.ruleId &&
        owned.value.rulesetId === output.rulesetId
      ) {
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
  } satisfies Provider.ProviderServiceInput<HostRule<string>>;
});
