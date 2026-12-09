import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Drizzle from "@alchemy.run/drizzle/Providers";
import CatalogWorker from "@rat-stack/catalog-server/CatalogWorker";
import MemesWorker, { MemeImages } from "@rat-stack/memes-server/memes-worker";
import SwagWorker from "@rat-stack/swag-server/SwagWorker";
import { SwagVaultDatabase } from "@rat-stack/swag/Vault/SwagVaultD1";
import { turboCache } from "@rat-stack/turbo-cache";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import privateAuth from "../site/src/auth/private-worker.js";
import { SWAG_VAULT_BINDING } from "../site/src/swag/swag-vault-d1.js";
import Mischief from "../site/src/worker.js";
import Workshop from "../site/src/workshop-worker.js";
import { Website } from "../web/src/website.js";
import { ratstackState } from "./src/state-store.js";

const suggestionQueueBinding = Effect.fn("suggestionQueueBinding")(
  function* suggestionQueueBinding(
    site: Effect.Success<typeof Mischief>,
    catalog: Effect.Success<typeof CatalogWorker>
  ) {
    const token = yield* Config.option(
      Config.Redacted("CATALOG_OPERATOR_TOKEN")
    );

    yield* site.bind`${catalog}`({
      bindings: [
        { name: "CATALOG", service: catalog.workerName, type: "service" },
      ],
      env: Option.match(token, {
        onNone: () => ({}),
        onSome: (value) => ({ CATALOG_OPERATOR_TOKEN: value }),
      }),
    });
  }
);

const optionalEnv = (name: string, value: Option.Option<Redacted.Redacted>) =>
  Option.match(value, {
    onNone: () => ({}),
    onSome: (secret) => ({ [name]: secret }),
  });

const secret = (name: string) => Config.option(Config.Redacted(name));

const swagBindings = Effect.fn("swagBindings")(function* swagBindings(
  site: Effect.Success<typeof Mischief>,
  swag: Effect.Success<typeof SwagWorker>,
  vault: Effect.Success<typeof SwagVaultDatabase>
) {
  yield* site.bind`${vault}`({
    bindings: [
      { name: SWAG_VAULT_BINDING, databaseId: vault.databaseId, type: "d1" },
    ],
  });

  yield* site.bind`${swag}`({
    bindings: [{ name: "SWAG", service: swag.workerName, type: "service" }],
    env: {
      ...optionalEnv("SWAG_INTAKE_TOKEN", yield* secret("SWAG_INTAKE_TOKEN")),
      ...optionalEnv("SWAG_PEPPER", yield* secret("SWAG_PEPPER")),
      ...optionalEnv("SWAG_ID_KEY", yield* secret("SWAG_ID_KEY")),
      ...optionalEnv(
        "SWAG_SEAL_PUBLIC_KEY",
        yield* secret("SWAG_SEAL_PUBLIC_KEY")
      ),
    },
  });
});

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
            target: "ratstack.sh.",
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

      yield* dnsAidService("DnsAidIndexSvcb", "_index._agents.ratstack.sh");
      yield* dnsAidService("DnsAidA2aSvcb", "_a2a._agents.ratstack.sh");
      yield* dnsAidService("DnsAidMcpSvcb", "_mcp._agents.ratstack.sh");
      yield* Cloudflare.DNS.Record("DnsAidIndexTxt", {
        content: '"agents=rat-stack:mcp,rat-stack:a2a"',
        name: "_index._agents.ratstack.sh",
        ttl: 3600,
        type: "TXT",
        zoneId: zone.zoneId,
      }).pipe(
        // oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- This fixed ratstack.sh discovery record is shared with production in every main Stack stage.
        retain()
      );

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

      if (stage === "prod") {
        yield* Cloudflare.Email.Rule("MemesTakedownForwardRule", {
          actions: [{ type: "forward", value: [address.email] }],
          enabled: true,
          matchers: [
            {
              field: "to",
              type: "literal",
              value: "memes-takedown@ratstack.sh",
            },
          ],
          name: "memes-takedown",
          zone: routing.zoneId,
        }).pipe(retain(stage === "prod"));
      }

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

    const catalog = yield* CatalogWorker.pipe(retain(stage === "prod"));

    yield* suggestionQueueBinding(mischief, catalog);

    const swagVault = yield* SwagVaultDatabase.pipe(retain(stage === "prod"));
    const swag = yield* SwagWorker.pipe(retain(stage === "prod"));

    yield* swagBindings(mischief, swag, swagVault);

    const memeImages = yield* MemeImages;
    const memes = yield* MemesWorker.pipe(retain(stage === "prod"));

    return {
      ...gatewayUrls,
      catalogUrl: catalog.url,
      swagUrl: swag.url,
      memesUrl: memes.url,
      memeImageBucket: memeImages.bucketName,
    };
  }).pipe(
    Effect.provide(
      Layer.unwrap(
        Config.Boolean("AUTH_ENABLED").pipe(
          Config.withDefault(false),
          Effect.map((enabled) => (enabled ? privateAuth : Layer.empty))
        )
      )
    )
  )
);
