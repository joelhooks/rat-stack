import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  doTicketBindings,
  hmacIntakeTicketLayer,
} from "@rat-stack/intake-live";
import type { TicketBinding } from "@rat-stack/intake-live";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Config, Effect, Layer, Option, Redacted } from "effect";

class SiteTicket extends Cloudflare.DurableObject<SiteTicket>()(
  "SiteTicket",
  Effect.gen(function* makeSiteTicket() {
    const state = yield* Cloudflare.DurableObjectState;

    // @effect-diagnostics-next-line returnEffectInGen:off -- Alchemy initializes each instance in a separate runtime context.
    return Effect.gen(function* makeInstance() {
      const runtime = yield* Effect.context<RuntimeContext>();

      return {
        alarm: () =>
          state.storage.deleteAll().pipe(Effect.provideContext(runtime)),
        bindTicket: (submissionId: string, expiresAt: number) =>
          state.storage
            .transaction((tx) =>
              Effect.gen(function* claimTicket() {
                const held = yield* tx.get<string>("submission");

                if (held !== undefined) {
                  return (
                    held === submissionId ? "same" : "other"
                  ) satisfies TicketBinding;
                }

                yield* tx.put("submission", submissionId);
                yield* tx.setAlarm(expiresAt);

                return "first" satisfies TicketBinding;
              })
            )
            .pipe(Effect.provideContext(runtime), Effect.orDie),
      };
    });
  })
) {}

export const siteTickets = Effect.gen(function* siteTickets() {
  const tickets = yield* SiteTicket;
  const secret = yield* Config.option(Config.Redacted("INTEREST_TOKEN_SECRET"));

  if (Option.isNone(secret)) {
    return Layer.empty;
  }

  const siteSecret = Redacted.make(
    `site-tickets:v1:${Redacted.value(secret.value)}`
  );

  return hmacIntakeTicketLayer(siteSecret).pipe(
    Layer.provide(doTicketBindings((nonce) => tickets.getByName(nonce)))
  );
});
