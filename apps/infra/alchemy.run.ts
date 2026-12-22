import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Drizzle from "@alchemy.run/drizzle/Providers";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { dnsAid } from "../site/src/agent-front-door.js";
import { catalogStack } from "../site/src/catalog.js";
import { feedbackStack } from "../site/src/learn-feedback.js";
import { swagStack } from "../site/src/swag.js";
import Mischief from "../site/src/worker.js";
import Workshop from "../site/src/workshop.js";
import { Website } from "../web/src/website.js";
import { memesStack, memesTakedownMail } from "./src/memes.js";
import { ratstackState } from "./src/state-store.js";
import { turboCache } from "./src/turbo-cache.js";

const gateway = Effect.gen(function* declareGateway() {
  const website = yield* Website;
  const mischief = yield* Mischief;

  yield* mischief.bind`${website}`({
    bindings: [
      { name: "WEBSITE", service: website.workerName, type: "service" },
    ],
  });

  return {
    mischief,
    urls: { mischiefUrl: mischief.url, websiteUrl: website.url },
  };
});

export default Alchemy.Stack(
  "RatStack",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      DomainCloudflare.providers(),
      Drizzle.providers()
    ),
    state: ratstackState(),
  },
  Effect.gen(function* stack() {
    const stage = yield* Stage;

    const dev = yield* Alchemy.ALCHEMY_DEV;

    if (!dev) {
      const zone = yield* Cloudflare.Zone.Zone("RatstackZone", {
        name: "ratstack.sh",
      }).pipe(
        adopt(true),
        // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- Every main Stack stage adopts the same production zone; deleting it destroys shared DNS.
        retain()
      );

      yield* dnsAid(zone);

      yield* Cloudflare.DNS.Record("PostShibaDkimCname", {
        content: "174.customers.postshiba.com",
        name: "ps1._domainkey.ratstack.sh",
        proxied: false,
        ttl: 3600,
        type: "CNAME",
        zoneId: zone.zoneId,
      }).pipe(
        // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- Production mail uses this fixed DKIM record across all main Stack stages.
        retain()
      );

      yield* Cloudflare.DNS.Record("PostShibaReturnPathCname", {
        content: "rp.postshiba.com",
        name: "rp.ratstack.sh",
        proxied: false,
        ttl: 3600,
        type: "CNAME",
        zoneId: zone.zoneId,
      }).pipe(
        // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- Production mail uses this fixed return-path record across all main Stack stages.
        retain()
      );

      yield* Cloudflare.DNS.Record("DmarcTxt", {
        content: '"v=DMARC1; p=none;"',
        name: "_dmarc.ratstack.sh",
        ttl: 3600,
        type: "TXT",
        zoneId: zone.zoneId,
      }).pipe(
        // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- Production mail uses this fixed DMARC record across all main Stack stages.
        retain()
      );

      const forwardTo = yield* Config.schema(
        Schema.Redacted(Schema.NonEmptyString),
        "EMAIL_FORWARD_TO"
      );

      const routing = yield* Cloudflare.Email.Routing("RatstackEmailRouting", {
        zone: zone.zoneId,
      }).pipe(
        // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- Disabling routing on the shared ratstack.sh zone breaks production mail in every main Stack stage.
        retain()
      );

      const address = yield* Cloudflare.Email.Address(
        "WorkshopForwardAddress",
        {
          email: Redacted.value(forwardTo),
        }
      ).pipe(
        // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- This configured production forwarding destination may be shared by other stages and mail rules.
        retain()
      );

      yield* Cloudflare.Email.Rule("WorkshopForwardRule", {
        actions: [{ type: "forward", value: [address.email] }],
        enabled: true,
        matchers: [
          { field: "to", type: "literal", value: "workshop@ratstack.sh" },
        ],
        name: "workshop",
        zone: routing.zoneId,
      }).pipe(
        // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- Every main Stack stage names the same production workshop forwarding rule on ratstack.sh.
        retain()
      );

      yield* memesTakedownMail({ address, routing, stage });

      yield* Cloudflare.DNS.Dnssec("RatstackDnssec", {
        status: "active",
        zoneId: zone.zoneId,
      }).pipe(
        adopt(true),
        // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- Every main Stack stage adopts production DNSSEC; removing it breaks the shared zone's trust chain.
        retain()
      );
    }

    const { mischief, urls: gatewayUrls } = yield* gateway;

    yield* Workshop;
    yield* turboCache;

    const catalog = yield* catalogStack(mischief);

    const swag = yield* swagStack(mischief);

    const memes = yield* memesStack(stage);

    return {
      ...gatewayUrls,
      ...catalog,
      ...swag,
      ...memes,
    };
  }).pipe(Effect.provide(feedbackStack))
);
