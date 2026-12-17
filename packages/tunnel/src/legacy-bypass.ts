import type { GetPhasResponse } from "@distilled.cloud/cloudflare/rulesets";
import { Effect, Option, Schema } from "effect";

import type { HostRuleAttributes, HostRuleProps } from "./host-rule.js";

const bypass = Schema.Struct({
  action: Schema.Literal("set_cache_settings"),
  actionParameters: Schema.Struct({ cache: Schema.Literal(false) }),
  expression: Schema.String,
  id: Schema.NonEmptyString,
  ref: Schema.optional(Schema.NullOr(Schema.String)),
});

const isBypass = Schema.is(bypass);

const isCachePhase = Schema.is(
  Schema.Struct({
    phase: Schema.Literal("http_request_cache_settings"),
    zoneId: Schema.NonEmptyString,
    rulesetId: Schema.NonEmptyString,
    rules: Schema.Array(Schema.Unknown),
  })
);

class CacheAdoptionRefused extends Schema.TaggedError<
  CacheAdoptionRefused,
  { readonly brand: unique symbol }
>()("CacheAdoptionRefused", { hostname: Schema.String }) {
  override get message() {
    return `Cannot identify the original cache bypass for ${this.hostname}. A new rule could duplicate or overwrite another owner's rule. Fix: compare the saved zone, ruleset and rule IDs with Cloudflare before retrying.`;
  }
}

export const implicitRef = (rule: {
  readonly id?: string | null | undefined;
  readonly ref?: string | null | undefined;
}) => (rule.ref ?? "") === "" || rule.ref === rule.id;

export const legacyBypass = Effect.fn("TunnelRule.legacyBypass")(
  function* legacyBypass(
    output: Pick<HostRuleAttributes, "zoneId" | "rulesetId"> | undefined,
    { hostname, zoneId }: HostRuleProps,
    entry: Option.Option<GetPhasResponse>,
    ref: string
  ) {
    const refused = new CacheAdoptionRefused({ hostname });

    if (
      !isCachePhase(output) ||
      output.zoneId !== zoneId ||
      Option.isNone(entry) ||
      entry.value.id !== output.rulesetId
    ) {
      return yield* refused;
    }

    const expression = `http.host eq "${hostname}"`;

    const matches = output.rules
      .filter(isBypass)
      .filter((rule) => rule.expression === expression);

    const [saved] = matches;

    if (!saved || matches.length !== 1) {
      return yield* refused;
    }

    const live = entry.value.rules?.find((rule) => rule.id === saved.id);

    if (
      !isBypass(live) ||
      live.expression !== expression ||
      (!(implicitRef(saved) && implicitRef(live)) && live.ref !== ref) ||
      entry.value.rules?.some(
        (rule) => rule.ref === ref && rule.id !== saved.id
      )
    ) {
      return yield* refused;
    }

    return {
      configured: live.enabled === true,
      ruleId: saved.id,
      rulesetId: output.rulesetId,
      zoneId,
    } satisfies HostRuleAttributes;
  }
);
