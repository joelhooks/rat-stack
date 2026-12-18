import { NodeServices } from "@effect/platform-node";
import { AuthProviders, Stage } from "alchemy";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import { ConfigProvider, Effect, Layer } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";

export const services = (config: Record<string, string>) =>
  Layer.mergeAll(
    AlchemyContextLive.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          NodeServices.layer,
          SecureRandom.layerWebCrypto,
          Digest.layerWebCrypto
        )
      )
    ),
    Layer.succeed(Stage, "prod"),
    Layer.succeed(AuthProviders, {}),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() =>
        Effect.die("binding-declaration-must-not-call-provider")
      )
    ),
    ConfigProvider.layer(
      ConfigProvider.fromUnknown({
        EMAIL_FORWARD_TO: "forward@example.test",
        ...config,
      })
    )
  );
