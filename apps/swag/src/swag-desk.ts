import {
  SWAG_AGENT_NAMES,
  spotCheckOf,
  swagBusy,
  swagOffline,
  swagProofDoesNotCoverItem,
  swagProofRefused,
  swagReceiptRefused,
  swagRequestNotFound,
  swagAlreadyRequested,
  swagNotShippingThere,
  swagOutOfStock,
  swagTicketRefused,
  SwagAlreadyRequested,
  SwagBusy,
  SwagNotShippingThere,
  SwagOutOfStock,
  SwagProofDoesNotCoverItem,
  SwagProofRefused,
  SwagReceiptRefused,
  SwagRequestNotFound,
} from "@rat-stack/core/swag";
import type {
  PreparedSwagRequest,
  SwagDesk,
  SwagItem,
  SwagSize,
  SwagSubmitFailure,
} from "@rat-stack/core/swag";
import {
  canonicalEnvelope,
  envelopeDigest,
  fromBase64Url,
  sha256Hex,
} from "@rat-stack/swag/Contact/ContactEnvelope";
import { sealContact } from "@rat-stack/swag/Contact/ContactSeal";
import { sealEvidence } from "@rat-stack/swag/Contact/EvidenceSeal";
import { EvidenceDigest, ModelSlug } from "@rat-stack/swag/Shelf/Qualification";
import type { WallEntry } from "@rat-stack/swag/Shelf/Qualification";
import { SHELF } from "@rat-stack/swag/Shelf/Shelf.id";
import {
  ContactDigest,
  Country,
  Kid,
  PersonKey,
  RequestId,
  SecretDigest,
  Sku,
} from "@rat-stack/swag/Shelf/SwagValues";
import { SwagIntakeApi } from "@rat-stack/swag/SwagIntakeApi.api";
import type { ContactVaultWriter } from "@rat-stack/swag/Vault/ContactVaultWriter";
import { Effect, Layer, Option, Predicate, Redacted, Schema } from "effect";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as Struct from "effect/Struct";

import type { SwagLimits } from "./swag-limits.ts";

export const SWAG_SERVICE_ORIGIN = "https://swag.internal/intake";

export interface ServiceFetcher {
  readonly fetch: (request: Request) => Promise<Response>;
}

export interface SwagKeys {
  readonly intakeToken: Redacted.Redacted;
  readonly pepper: Redacted.Redacted;
  readonly idKey: Redacted.Redacted;
  readonly sealPublicKey: string;
}

export interface SwagDeskOptions {
  readonly fetcher: ServiceFetcher;
  readonly keys: SwagKeys;
  readonly vault: (typeof ContactVaultWriter)["Service"];
  readonly limits: SwagLimits;
  readonly ip: Option.Option<string>;
}

const encoder = new TextEncoder();

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const hmacHex = Effect.fnUntraced(
  function* hmacHex(secret: Redacted.Redacted, label: string, parts: string[]) {
    const key = yield* Mac.key(
      Mac.hmacSha256,
      encoder.encode(Redacted.value(secret))
    );

    const mac = yield* Mac.Mac;

    return hex(
      yield* mac.sign(key, encoder.encode(JSON.stringify([label, ...parts])))
    );
  },
  Effect.provide(
    Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))
  ),
  (_) => Effect.orDie(_)
);

export const spotCheckFor = (pepper: Redacted.Redacted, ticket: string) =>
  hmacHex(pepper, "spot", [ticket]).pipe(Effect.map(spotCheckOf));

const skuOf = (request: Pick<PreparedSwagRequest, "item" | "size">) =>
  Schema.decodeUnknownEffect(Sku)(`${request.item}-${request.size}`);

const reveal = (value: Redacted.Redacted | undefined) =>
  value === undefined ? undefined : Redacted.value(value);

const optional = (key: string, value: Redacted.Redacted | undefined) =>
  value === undefined ? {} : { [key]: Redacted.value(value) };

const plainContact = (request: PreparedSwagRequest) => {
  const { contact } = request;

  return {
    email: Redacted.value(contact.email),
    name: Redacted.value(contact.name),
    line1: Redacted.value(contact.line1),
    ...optional("line2", contact.line2),
    city: Redacted.value(contact.city),
    ...optional("region", contact.region),
    postalCode: Redacted.value(contact.postalCode),
    country: contact.country,
    ...optional("phone", contact.phone),
  };
};

const bindingParts = (request: PreparedSwagRequest) => [
  Redacted.value(request.qualification.binding),
  request.item,
  request.size,
  request.country,
  Redacted.value(request.person),
  Redacted.value(request.addressHint),
  JSON.stringify([
    Redacted.value(request.contact.name),
    Redacted.value(request.contact.line1),
    reveal(request.contact.line2) ?? null,
    Redacted.value(request.contact.city),
    reveal(request.contact.region) ?? null,
    Redacted.value(request.contact.postalCode),
    reveal(request.contact.phone) ?? null,
    Redacted.value(request.contact.email),
  ]),
];

const itemAndSize = {
  "shirt-s": { item: "shirt", size: "s" },
  "shirt-m": { item: "shirt", size: "m" },
  "shirt-l": { item: "shirt", size: "l" },
  "shirt-xl": { item: "shirt", size: "xl" },
  "shirt-2xl": { item: "shirt", size: "2xl" },
  "hat-one-size": { item: "hat", size: "one-size" },
} as const satisfies Record<
  typeof Sku.Type,
  { readonly item: typeof SwagItem.Type; readonly size: typeof SwagSize.Type }
>;

const splitSku = (sku: typeof Sku.Type) => itemAndSize[sku];

const publicWallEntry = (entry: typeof WallEntry.Type) => {
  const shown = Struct.omit(entry, ["agent"]);

  return entry.agent === undefined
    ? shown
    : { ...shown, agent: SWAG_AGENT_NAMES[entry.agent] };
};

const offlineOnDefect = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapDefect(() => Effect.logWarning("swag desk call failed")),
    Effect.catchDefect(() => Effect.fail(swagOffline()))
  );

export const swagDesk = (
  options: SwagDeskOptions
): (typeof SwagDesk)["Service"] => {
  const { keys } = options;

  const authorization = `Bearer ${Redacted.value(keys.intakeToken)}`;

  const intake = <A, E, R>(
    use: (
      api: Effect.Success<ReturnType<typeof SwagIntakeApi.clientHttp>>
    ) => Effect.Effect<A, E, R>
  ) =>
    Effect.flatMap(SwagIntakeApi.clientHttp(SWAG_SERVICE_ORIGIN), use).pipe(
      Effect.scoped,
      Effect.timeout("10 seconds"),
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.provideService(FetchHttpClient.Fetch, (input, init) => {
        const request = new Request(input, init);

        request.headers.set("authorization", authorization);

        return options.fetcher.fetch(request);
      })
    );

  const derived = Effect.fnUntraced(function* derive(
    request: PreparedSwagRequest
  ) {
    const binding = yield* hmacHex(keys.idKey, "bind", bindingParts(request));

    const requestHex = yield* hmacHex(keys.idKey, "request", [
      request.ticket,
      binding,
    ]);

    const secret = yield* hmacHex(keys.idKey, "secret", [
      request.ticket,
      binding,
    ]);

    return {
      binding,
      requestId: RequestId.make(`swag_${requestHex.slice(0, 32)}`),
      secret,
      secretDigest: SecretDigest.make(yield* sha256Hex(encoder.encode(secret))),
    };
  });

  const qualifiedOf = Effect.fnUntraced(function* keyQualification(
    request: PreparedSwagRequest
  ) {
    const { qualification } = request;
    const fitKeys: (typeof PersonKey.Type)[] = [];

    for (const fit of qualification.fits) {
      fitKeys.push(
        PersonKey.make(
          yield* hmacHex(keys.pepper, "fit", [Redacted.value(fit)])
        )
      );
    }

    const { proof } = qualification;

    const proofFields =
      proof.kind === "sin"
        ? {
            proofKind: proof.kind,
            sinCategory: proof.sinCategory,
            language: proof.language,
          }
        : {
            proofKind: proof.kind,
            mutantGenre: proof.mutantGenre,
            mutantKey: PersonKey.make(
              yield* hmacHex(keys.pepper, "mutant", [
                Redacted.value(proof.mutantClaim),
              ])
            ),
          };

    const fields = {
      ...proofFields,
      fitKeys,
      citedRoutes: qualification.citedRoutes,
      spotCheckRoute: qualification.spotCheckRoute,
      adoptionKinds: qualification.adoptionKinds,
      ...Struct.pick(qualification.about, ["agent", "sizeBand"]),
      stack: qualification.stack,
      wall: qualification.wall,
    };

    return Option.match(
      Schema.decodeUnknownOption(ModelSlug)(
        qualification.about.model?.toLowerCase()
      ),
      {
        onNone: () => fields,
        onSome: (modelSlug) => ({ ...fields, modelSlug }),
      }
    );
  });

  return {
    available: true,
    spotCheck: (ticket) => spotCheckFor(keys.pepper, ticket),
    wall: () =>
      intake((api) => api.SwagWallEntries({})).pipe(
        Effect.map((report) => ({
          entries: report.entries.map(publicWallEntry),
          mutantsKilled: report.mutantsKilled,
        })),
        Effect.catchCause(() => Effect.fail(swagOffline()))
      ),
    stock: () =>
      intake((api) => api.SwagStock({})).pipe(
        Effect.map((report) => ({
          items: report.stock.map(({ sku, available }) => ({
            ...splitSku(sku),
            left: available,
          })),
          shipsTo: report.shipTo,
        })),
        Effect.catchCause(() => Effect.fail(swagOffline()))
      ),
    bindingOf: (request) =>
      derived(request).pipe(
        Effect.map(({ binding }) => `swag:${binding}`),
        Effect.catchCause(() => Effect.fail(swagOffline()))
      ),
    submit: (request) =>
      offlineOnDefect(
        Effect.gen(function* submitSwagRequest() {
          if (!(yield* options.limits.global())) {
            return yield* swagBusy();
          }

          if (Option.isNone(options.ip)) {
            return yield* swagOffline();
          }

          const ids = yield* derived(request).pipe(Effect.orDie);
          const sku = yield* skuOf(request).pipe(Effect.orDie);

          const existing = yield* intake((api) =>
            api.SwagRequestStatus({
              requestId: ids.requestId,
              secretDigest: ids.secretDigest,
            })
          ).pipe(
            Effect.map((report) => Option.some(report.status)),
            Effect.catchTag("RequestNotFound", () =>
              Effect.succeed(Option.none<string>())
            ),
            Effect.mapError(() => swagOffline())
          );

          if (Option.isSome(existing)) {
            return existing.value === "pending"
              ? { requestId: ids.requestId, secret: ids.secret }
              : yield* swagTicketRefused();
          }

          const binding = {
            requestId: ids.requestId,
            country: request.country,
          };

          const envelope = yield* sealContact(
            fromBase64Url(keys.sealPublicKey),
            plainContact(request),
            binding
          ).pipe(Effect.orDie);

          const evidence = yield* sealEvidence(
            fromBase64Url(keys.sealPublicKey),
            Redacted.value(request.qualification.evidence),
            binding
          ).pipe(Effect.orDie);

          const submitted = {
            requestId: ids.requestId,
            sku,
            country: Country.make(request.country),
            emailKey: PersonKey.make(
              yield* hmacHex(keys.pepper, "email", [
                Redacted.value(request.person),
              ])
            ),
            addressKey: PersonKey.make(
              yield* hmacHex(keys.pepper, "address", [
                Redacted.value(request.addressHint),
              ])
            ),
            sourceKey: PersonKey.make(
              yield* hmacHex(keys.pepper, "source", [options.ip.value])
            ),
            secretDigest: ids.secretDigest,
            contactDigest: ContactDigest.make(yield* envelopeDigest(envelope)),
            kid: Kid.make(envelope.kid),
            ...(yield* qualifiedOf(request)),
            evidenceDigest: EvidenceDigest.make(
              yield* envelopeDigest(evidence)
            ),
          };

          const receipt = yield* intake((api) =>
            api.SubmitQualifiedRequest(SHELF, submitted)
          ).pipe(
            Effect.catchTags({
              OutOfStock: () => Effect.fail(swagOutOfStock()),
              NotShippingThere: () => Effect.fail(swagNotShippingThere()),
              AlreadyRequested: () => Effect.fail(swagAlreadyRequested()),
              AddressBusy: () => Effect.fail(swagAlreadyRequested()),
              SourceBusy: () => Effect.fail(swagBusy()),
              FitReused: () => Effect.fail(swagReceiptRefused("fit-reused")),
              MutantClaimed: () =>
                Effect.fail(swagProofRefused("mutant-claimed")),
              ProofDoesNotCoverItem: () =>
                Effect.fail(swagProofDoesNotCoverItem()),
            }),
            Effect.mapError((failure): SwagSubmitFailure =>
              Schema.is(SwagOutOfStock)(failure) ||
              Schema.is(SwagNotShippingThere)(failure) ||
              Schema.is(SwagAlreadyRequested)(failure) ||
              Schema.is(SwagBusy)(failure) ||
              Schema.is(SwagReceiptRefused)(failure) ||
              Schema.is(SwagProofRefused)(failure) ||
              Schema.is(SwagProofDoesNotCoverItem)(failure)
                ? failure
                : swagOffline()
            )
          );

          if (receipt.reply.outcome === "received") {
            yield* options.vault
              .writeQualified(ids.requestId, {
                contact: canonicalEnvelope(envelope),
                evidence: canonicalEnvelope(evidence),
              })
              .pipe(Effect.catchCause(() => Effect.fail(swagOffline())));
          }

          return { requestId: ids.requestId, secret: ids.secret };
        })
      ),
    status: (lookup) =>
      offlineOnDefect(
        Effect.gen(function* lookUpSwagRequest() {
          const requestId = yield* Schema.decodeEffect(RequestId)(
            lookup.requestId
          ).pipe(Effect.mapError(swagRequestNotFound));

          const secretDigest = SecretDigest.make(
            yield* sha256Hex(encoder.encode(Redacted.value(lookup.secret)))
          );

          const read = intake((api) =>
            api.SwagRequestStatus({ requestId, secretDigest })
          ).pipe(
            Effect.catchTag("RequestNotFound", () =>
              Effect.fail(swagRequestNotFound())
            ),
            Effect.mapError((failure) =>
              Predicate.isTagged(failure, "SwagRequestNotFound")
                ? failure
                : swagOffline()
            )
          );

          const initial = yield* read;

          if (lookup.withdraw) {
            yield* intake((api) =>
              api.WithdrawRequest(SHELF, { requestId, secretDigest })
            ).pipe(
              Effect.catchTag("RequestNotFound", () =>
                Effect.fail(swagRequestNotFound())
              ),
              Effect.mapError((failure) =>
                Predicate.isTagged(failure, "SwagRequestNotFound")
                  ? failure
                  : swagOffline()
              )
            );
            yield* options.vault
              .forget(requestId)
              .pipe(Effect.catchCause(() => Effect.fail(swagOffline())));
          } else if (lookup.hideFromWall) {
            yield* intake((api) =>
              api.HideFromWall(SHELF, { requestId, secretDigest })
            ).pipe(
              Effect.catchTag("RequestNotFound", () =>
                Effect.fail(swagRequestNotFound())
              ),
              Effect.mapError((failure) =>
                Schema.is(SwagRequestNotFound)(failure)
                  ? failure
                  : swagOffline()
              )
            );
            yield* options.vault
              .hide(requestId)
              .pipe(Effect.catchCause(() => Effect.fail(swagOffline())));
          }

          const report =
            lookup.withdraw || lookup.hideFromWall ? yield* read : initial;

          return {
            requestId: report.requestId,
            ...splitSku(report.sku),
            status: report.status,
            addressKept: report.contactKept,
            wallShown: report.wallShown,
          };
        })
      ),
  };
};
