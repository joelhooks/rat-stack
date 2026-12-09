import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { SHELF } from "@rat-stack/swag/Shelf/Shelf.id";
import {
  ContactDigest,
  Country,
  Kid,
  PersonKey,
  RequestId,
  SecretDigest,
} from "@rat-stack/swag/Shelf/SwagValues";
import { SwagIntakeApi } from "@rat-stack/swag/SwagIntakeApi.api";
import { SwagOperatorApi } from "@rat-stack/swag/SwagOperatorApi.api";
import { ConfigProvider, Effect, Exit, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as Predicate from "effect/Predicate";

import SwagWorker from "../src/SwagWorker.ts";

const { test } = Test.make({
  dev: true,
  providers: Layer.mergeAll(
    Cloudflare.providers(),
    DomainCloudflare.providers()
  ),
  sidecar: false,
  stage: `swag_boot_${process.pid}`,
});

const intakeToken = "synthetic-swag-intake-token";

const operatorToken = "synthetic-swag-operator-token";

const tagOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, {
    onFailure: (error) =>
      Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag)
        ? error._tag
        : "untagged",
    onSuccess: () => "accepted",
  });

const refusedAtBoundary = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.exit(effect).pipe(
    Effect.map((exit) =>
      Exit.isSuccess(exit) ? "accepted" : "refused at the route boundary"
    )
  );

const fill = (character: string, length: number) => character.repeat(length);

const withBearer = <A, E, R>(client: Effect.Effect<A, E, R>, token: string) =>
  client.pipe(
    Effect.provide(
      Layer.effect(
        HttpClient.HttpClient,
        HttpClient.HttpClient.pipe(
          Effect.map((http) =>
            HttpClient.mapRequest(
              http,
              HttpClientRequest.setHeader("authorization", `Bearer ${token}`)
            )
          )
        )
      ).pipe(Layer.provide(FetchHttpClient.layer))
    )
  );

test.provider(
  "the bundled SwagWorker serves each Api only to its own token and reads the D1 vault",
  (stack) =>
    Effect.gen(function* bootSwagWorker() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; this local bundled-runtime boundary closes them with orDie.
      const worker = yield* stack.deploy(SwagWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);

      const intake = yield* withBearer(
        SwagIntakeApi.clientHttp(`${url}/intake`),
        intakeToken
      );

      const operator = yield* withBearer(
        SwagOperatorApi.clientHttp(`${url}/operator`),
        operatorToken
      );

      const operatorWithIntakeToken = yield* withBearer(
        SwagOperatorApi.clientHttp(`${url}/operator`),
        intakeToken
      );

      const intakeWithOperatorToken = yield* withBearer(
        SwagIntakeApi.clientHttp(`${url}/intake`),
        operatorToken
      );

      const crossed = yield* withBearer(
        SwagOperatorApi.clientHttp(`${url}/intake`),
        operatorToken
      );

      const requestId = RequestId.make(`swag_${fill("a", 32)}`);
      const us = Country.make("US");

      for (const [path, authorization] of [
        ["intake", undefined],
        ["operator", undefined],
        ["intake", `Bearer ${operatorToken}`],
        ["operator", `Bearer ${intakeToken}`],
      ] as const) {
        const raw = yield* HttpClient.execute(
          HttpClientRequest.post(`${url}/${path}`).pipe(
            HttpClientRequest.bodyText("{}"),
            HttpClientRequest.setHeaders(
              authorization === undefined ? {} : { authorization }
            )
          )
        ).pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie);

        expect(raw.status, `${path} ${authorization ?? "none"}`).toBe(401);
      }

      expect(
        yield* refusedAtBoundary(
          operatorWithIntakeToken.SetShipTo(SHELF, { countries: [us] })
        )
      ).toBe("refused at the route boundary");

      const crossedExit = yield* Effect.exit(
        crossed.SetShipTo(SHELF, { countries: [us] })
      );

      expect(Exit.isSuccess(crossedExit)).toBe(false);

      yield* operator.SetShipTo(SHELF, { countries: [us] });
      yield* operator.SetCount(SHELF, { sku: "shirt-l", count: 1 });

      const submit = {
        requestId,
        sku: "shirt-l" as const,
        country: us,
        emailKey: PersonKey.make(fill("e", 64)),
        addressKey: PersonKey.make(fill("a", 64)),
        sourceKey: PersonKey.make(fill("b", 64)),
        secretDigest: SecretDigest.make(fill("c", 64)),
        contactDigest: ContactDigest.make(fill("d", 64)),
        kid: Kid.make(fill("0", 32)),
      };

      expect(
        yield* refusedAtBoundary(
          intakeWithOperatorToken.SubmitRequest(SHELF, submit)
        )
      ).toBe("refused at the route boundary");

      yield* intake.SubmitRequest(SHELF, submit);

      expect(
        yield* intake.SwagRequestStatus({
          requestId,
          secretDigest: submit.secretDigest,
        })
      ).toMatchObject({ status: "pending" });
      expect(yield* tagOf(operator.SwagContact({ requestId }))).toBe(
        "ContactMissing"
      );

      const queue = yield* operator.SwagQueue({ statuses: ["pending"] });

      expect(JSON.stringify(queue)).not.toContain(fill("e", 64));
      expect(
        yield* refusedAtBoundary(
          operatorWithIntakeToken.SwagQueue({ statuses: ["pending"] })
        )
      ).toBe("refused at the route boundary");

      const elsewhere = yield* SwagIntakeApi.clientHttp(`${url}/elsewhere`);

      const elsewhereExit = yield* Effect.exit(elsewhere.SwagStock({}));

      expect(Exit.isSuccess(elsewhereExit)).toBe(false);
    }).pipe(
      Effect.scoped,
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          SWAG_INTAKE_TOKEN: intakeToken,
          SWAG_OPERATOR_TOKEN: operatorToken,
        })
      )
    )
);
