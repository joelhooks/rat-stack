import type * as Cloudflare from "@alchemy.run/cloudflare";
import { SwagVaultDatabase } from "@rat-stack/swag/Vault/SwagVaultD1";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import { Array, Config, Effect, Option } from "effect";

import { SWAG_VAULT_BINDING } from "./swag-vault-d1.ts";
import SwagWorker from "./SwagWorker.ts";

export const swagStack = Effect.fn("swagStack")(function* swagStack(
  site: Cloudflare.Worker
) {
  const stage = yield* Stage;
  const vault = yield* SwagVaultDatabase.pipe(retain(stage === "prod"));
  const swag = yield* SwagWorker.pipe(retain(stage === "prod"));

  yield* site.bind`${vault}`({
    bindings: [
      { name: SWAG_VAULT_BINDING, databaseId: vault.databaseId, type: "d1" },
    ],
  });

  const secrets = yield* Effect.forEach(
    ["SWAG_INTAKE_TOKEN", "SWAG_PEPPER", "SWAG_ID_KEY", "SWAG_SEAL_PUBLIC_KEY"],
    (name) =>
      Config.option(Config.Redacted(name)).pipe(
        Effect.map(Option.map((value) => [name, value] as const))
      )
  );

  yield* site.bind`${swag}`({
    bindings: [{ name: "SWAG", service: swag.workerName, type: "service" }],
    env: Object.fromEntries(Array.getSomes(secrets)),
  });

  return { swagUrl: swag.url };
});
