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

const bearer = (token: string) => ({
  headers: { authorization: `Bearer ${token}` },
});

const tagOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, {
    onFailure: (error) =>
      Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag)
        ? error._tag
        : "untagged",
    onSuccess: () => "accepted",
  });

const fill = (character: string, length: number) => character.repeat(length);

test.provider(
  "the bundled SwagWorker serves each Api only to its own token and reads the D1 vault",
  (stack) =>
    Effect.gen(function* bootSwagWorker() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; this local bundled-runtime boundary closes them with orDie.
      const worker = yield* stack.deploy(SwagWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const intake = yield* SwagIntakeApi.clientHttp(`${url}/intake`);
      const operator = yield* SwagOperatorApi.clientHttp(`${url}/operator`);
      const crossed = yield* SwagOperatorApi.clientHttp(`${url}/intake`);
      const requestId = RequestId.make(`swag_${fill("a", 32)}`);
      const us = Country.make("US");

      expect(
        yield* tagOf(
          operator.SetShipTo(SHELF, { countries: [us] }, bearer(intakeToken))
        )
      ).toBe("Unauthorized");

      const crossedExit = yield* Effect.exit(
        crossed.SetShipTo(SHELF, { countries: [us] }, bearer(operatorToken))
      );

      expect(Exit.isSuccess(crossedExit)).toBe(false);

      yield* operator.SetShipTo(
        SHELF,
        { countries: [us] },
        bearer(operatorToken)
      );
      yield* operator.SetCount(
        SHELF,
        { sku: "shirt-l", count: 1 },
        bearer(operatorToken)
      );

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
        yield* tagOf(intake.SubmitRequest(SHELF, submit, bearer(operatorToken)))
      ).toBe("Unauthorized");

      yield* intake.SubmitRequest(SHELF, submit, bearer(intakeToken));

      expect(
        yield* intake.SwagRequestStatus(
          { requestId, secretDigest: submit.secretDigest },
          bearer(intakeToken)
        )
      ).toMatchObject({ status: "pending" });
      expect(
        yield* tagOf(operator.SwagContact({ requestId }, bearer(operatorToken)))
      ).toBe("ContactMissing");

      const queue = yield* operator.SwagQueue(
        { statuses: ["pending"] },
        bearer(operatorToken)
      );

      expect(JSON.stringify(queue)).not.toContain(fill("e", 64));
      expect(
        yield* tagOf(
          operator.SwagQueue({ statuses: ["pending"] }, bearer(intakeToken))
        )
      ).toBe("Unauthorized");

      const elsewhere = yield* SwagIntakeApi.clientHttp(`${url}/elsewhere`);

      const elsewhereExit = yield* Effect.exit(
        elsewhere.SwagStock({}, bearer(intakeToken))
      );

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
