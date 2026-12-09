import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { sha256Hex } from "@rat-stack/swag/Contact/ContactEnvelope";
import {
  canonicalWallEntry,
  EntryDigest,
  EvidenceDigest,
} from "@rat-stack/swag/Shelf/Qualification";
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

      const sinner = RequestId.make(`swag_${fill("b", 32)}`);

      yield* operator.SetCount(SHELF, { sku: "hat-one-size", count: 1 });
      yield* intake.SubmitQualifiedRequest(SHELF, {
        requestId: sinner,
        sku: "hat-one-size",
        country: us,
        emailKey: PersonKey.make(fill("1", 64)),
        addressKey: PersonKey.make(fill("2", 64)),
        sourceKey: PersonKey.make(fill("3", 64)),
        secretDigest: SecretDigest.make(fill("4", 64)),
        contactDigest: ContactDigest.make(fill("5", 64)),
        kid: Kid.make(fill("0", 32)),
        proofKind: "sin",
        sinCategory: "swallowed-error",
        language: "ts",
        fitKeys: [PersonKey.make(fill("6", 64)), PersonKey.make(fill("7", 64))],
        citedRoutes: ["/lore/the-fence", "/systems/fence"],
        spotCheckRoute: "/lore/the-fence",
        adoptionKinds: [],
        agent: "codex",
        stack: [],
        wall: "show",
        evidenceDigest: EvidenceDigest.make(fill("8", 64)),
      });
      yield* operator.Approve(SHELF, { requestId: sinner });
      yield* operator.RateSin(SHELF, {
        requestId: sinner,
        severity: "felony",
        category: "swallowed-error",
      });

      const entry = {
        excerpt: "try {\n  await charge(order)\n} catch {}",
        roast: "An empty catch around money.",
        category: "swallowed-error" as const,
        severity: "felony" as const,
        language: "ts" as const,
        month: "2026-12",
        agent: "codex" as const,
        badge: false,
        caughtBy: "/lore/errors-are-part-of-the-interface",
      };

      const entryDigest = EntryDigest.make(
        yield* sha256Hex(new TextEncoder().encode(canonicalWallEntry(entry)))
      );

      const mismatched = yield* Effect.exit(
        operator.PublishConfession(SHELF, {
          requestId: sinner,
          entry: { ...entry, roast: "Not the text that was hashed." },
          entryDigest,
        })
      );

      expect(Exit.isSuccess(mismatched)).toBe(false);
      expect((yield* intake.SwagWallEntries({})).entries).toEqual([]);

      yield* operator.PublishConfession(SHELF, {
        requestId: sinner,
        entry,
        entryDigest,
      });

      expect((yield* intake.SwagWallEntries({})).entries).toEqual([entry]);

      yield* operator.UnpublishConfession(SHELF, { requestId: sinner });

      expect((yield* intake.SwagWallEntries({})).entries).toEqual([]);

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
