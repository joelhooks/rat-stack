import { CloudflareEnvironment } from "@alchemy.run/cloudflare";
import {
  apiTokenCredentials,
  Credentials,
} from "@distilled.cloud/cloudflare/Credentials";
import { noopSession } from "alchemy/Report";
import { Effect, Layer, Redacted, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const apiToken = Redacted.make("fixture-placeholder");

export const accountId = "account-fixture";

export const hostname = "app.example.test";

export const identity = {
  fqn: "AppTunnel",
  id: "AppTunnel",
  instanceId: "fixture-instance",
};

export const deployInput = { ...identity, bindings: [], session: noopSession };

export const cloudflare = (client: HttpClient.HttpClient) =>
  Layer.mergeAll(
    Layer.succeed(HttpClient.HttpClient, client),
    Layer.succeed(
      Credentials,
      Effect.succeed(apiTokenCredentials({ apiToken }))
    ),
    Layer.succeed(
      CloudflareEnvironment,
      Effect.succeed({
        type: "apiToken",
        accountId,
        apiToken,
        source: { type: "env" },
      })
    )
  );

export const envelope = (
  request: Parameters<typeof HttpClientResponse.fromWeb>[0],
  result: Schema.Json
) =>
  HttpClientResponse.fromWeb(request, Response.json({ success: true, result }));

export const ruleBody = (
  request: Parameters<typeof HttpClientResponse.fromWeb>[0]
) => {
  if (!("body" in request.body) || !(request.body.body instanceof Uint8Array)) {
    return Effect.die("Expected a JSON rule body");
  }

  return Schema.decodeEffect(Schema.fromJsonString(Schema.JsonObject))(
    new TextDecoder().decode(request.body.body)
  ).pipe(Effect.orDie);
};

export const zoneId = "fixture-zone";

export const rulesetsPath = `/client/v4/zones/${zoneId}/rulesets`;

export const ruleset = {
  id: "fixture-phase",
  name: "default",
  kind: "zone",
  version: "1",
};

export const rulesPath = `${rulesetsPath}/${ruleset.id}/rules`;
