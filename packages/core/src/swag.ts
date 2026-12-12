import { implement } from "@rat-stack/capability/implement";
import {
  Context,
  Effect,
  Match,
  Option,
  Predicate,
  Redacted,
  Schema,
} from "effect";
import * as Struct from "effect/Struct";

import { IntakeTicket, TicketSourceSchema } from "./intake-ticket.js";
import type { SwagAlreadyRequested } from "./swag-already-requested.js";
import { swagBusy } from "./swag-busy.js";
import type { SwagBusy } from "./swag-busy.js";
import {
  requestSwagContract,
  SWAG_REVIEW,
  SWAG_TICKET_SOURCE,
  swagRequestContract,
  swagStockContract,
  swagWallContract,
} from "./swag-contracts.js";
import type {
  RequestSwagInputType,
  SwagRequestOutputType,
  SwagStockOutputType,
  SwagWallOutputType,
} from "./swag-contracts.js";
import { addressHintKey, personEmail } from "./swag-normalize.js";
import type { SwagNotShippingThere } from "./swag-not-shipping-there.js";
import { swagOffline } from "./swag-offline.js";
import type { SwagOffline } from "./swag-offline.js";
import type { SwagOutOfStock } from "./swag-out-of-stock.js";
import { swagProofDoesNotCoverItem } from "./swag-proof-does-not-cover-item.js";
import type { SwagProofDoesNotCoverItem } from "./swag-proof-does-not-cover-item.js";
import { swagProofRefused } from "./swag-proof-refused.js";
import type { SwagProofRefused } from "./swag-proof-refused.js";
import {
  CITATIONS_MIN,
  citedRouteOf,
  evidenceFits,
  FIT_MIN,
  looksLikeSecret,
  markdownTwinOf,
  normalizeQuoteText,
  QUOTE_MIN,
  quoteIsOnPage,
} from "./swag-qualify.js";
import type {
  MUTANT_GENRES,
  SIN_CATEGORIES,
  SIN_LANGUAGES,
  SIZE_BANDS,
  STACK_TAGS,
  SWAG_AGENTS,
  ADOPTION_KINDS,
  WALL_CHOICES,
} from "./swag-qualify.js";
import { swagReceiptRefused } from "./swag-receipt-refused.js";
import type { SwagReceiptRefused } from "./swag-receipt-refused.js";
import type { SwagRequestNotFound } from "./swag-request-not-found.js";
import type { SwagTicketRefused } from "./swag-ticket-refused.js";
import {
  SWAG_TICKET_TTL_MINUTES,
  swagTicketRefused,
} from "./swag-ticket-refused.js";

export {
  RequestSwagInput,
  SwagAbout,
  SwagAdoption,
  SwagAdoptionKind,
  SwagAgent,
  SwagCitation,
  SwagMutantGenre,
  SwagMutantProof,
  SwagProof,
  SwagReceiptProof,
  SwagSeverity,
  SwagSinCategory,
  SwagSinLanguage,
  SwagSinProof,
  SwagSizeBand,
  SwagStackTag,
  SwagWallChoice,
  SwagWallEntry,
  SwagWallOutput,
  swagWallContract,
  requestSwagContract,
  SWAG_REVIEW,
  SWAG_TICKET_SOURCE,
  SwagCountry,
  swagContracts,
  SwagEmail,
  SwagItem,
  SwagReceipt,
  SwagRequestId,
  SwagRequestInput,
  SwagRequestOutput,
  swagRequestContract,
  SwagSecret,
  SwagShipTo,
  SwagSize,
  SwagStatus,
  SwagStockOutput,
  swagStockContract,
  SwagTicket,
  sizesOf,
} from "./swag-contracts.js";

export type {
  RequestSwagInputType,
  SwagRequestOutputType,
  SwagStockOutputType,
  SwagWallOutputType,
} from "./swag-contracts.js";

export {
  ADOPTION_KINDS,
  ADOPTION_KINDS_MAX,
  CITATIONS_MAX,
  CITATIONS_MIN,
  EVIDENCE_MAX_BYTES,
  EVIDENCE_MAX_LINES,
  EVIDENCE_OUTER_MAX,
  FIT_MAX,
  FIT_MIN,
  MUTANT_GENRES,
  NOTE_MAX,
  QUOTE_MAX,
  QUOTE_MIN,
  SEVERITIES,
  SIN_CATEGORIES,
  SIN_CAUGHT_BY,
  SIN_LANGUAGES,
  SIZE_BANDS,
  SPOT_CHECK_POOL,
  STACK_TAGS,
  SWAG_AGENTS,
  SWAG_AGENT_NAMES,
  WALL_CHOICES,
  WALL_MAX_ENTRIES,
  citedRouteOf,
  evidenceFits,
  looksLikeSecret,
  markdownTwinOf,
  normalizeQuoteText,
  quoteIsOnPage,
  spotCheckOf,
} from "./swag-qualify.js";

export type { SinCategoryValue } from "./swag-qualify.js";

export {
  SWAG_RECEIPT_MESSAGES,
  SwagReceiptRefused,
  swagReceiptRefused,
} from "./swag-receipt-refused.js";

export type { SwagReceiptReason } from "./swag-receipt-refused.js";

export {
  SWAG_PROOF_MESSAGES,
  SwagProofRefused,
  swagProofRefused,
} from "./swag-proof-refused.js";

export type { SwagProofReason } from "./swag-proof-refused.js";

export {
  SWAG_PROOF_DOES_NOT_COVER_ITEM,
  SwagProofDoesNotCoverItem,
  swagProofDoesNotCoverItem,
} from "./swag-proof-does-not-cover-item.js";

export {
  SWAG_ALREADY_REQUESTED,
  SwagAlreadyRequested,
  swagAlreadyRequested,
} from "./swag-already-requested.js";

export { SWAG_BUSY, SwagBusy, swagBusy } from "./swag-busy.js";

export {
  SWAG_NOT_SHIPPING_THERE,
  SwagNotShippingThere,
  swagNotShippingThere,
} from "./swag-not-shipping-there.js";

export { SWAG_OFFLINE, SwagOffline, swagOffline } from "./swag-offline.js";

export {
  SWAG_OUT_OF_STOCK,
  SwagOutOfStock,
  swagOutOfStock,
} from "./swag-out-of-stock.js";

export {
  SWAG_REQUEST_NOT_FOUND,
  SwagRequestNotFound,
  swagRequestNotFound,
} from "./swag-request-not-found.js";

export {
  SWAG_TICKET_REFUSED,
  SWAG_TICKET_TTL_MINUTES,
  SwagTicketRefused,
  swagTicketRefused,
} from "./swag-ticket-refused.js";

export { addressHintKey, personEmail, swagSourceOf } from "./swag-normalize.js";

export const SWAG_TICKET_TTL_MILLIS = SWAG_TICKET_TTL_MINUTES * 60 * 1000;

export const swagTicketSource =
  Schema.decodeSync(TicketSourceSchema)(SWAG_TICKET_SOURCE);

export interface SwagContactFields {
  readonly email: Redacted.Redacted;
  readonly name: Redacted.Redacted;
  readonly line1: Redacted.Redacted;
  readonly line2: Redacted.Redacted | undefined;
  readonly city: Redacted.Redacted;
  readonly region: Redacted.Redacted | undefined;
  readonly postalCode: Redacted.Redacted;
  readonly country: string;
  readonly phone: Redacted.Redacted | undefined;
}

export type PreparedProof =
  | {
      readonly kind: "sin";
      readonly sinCategory: (typeof SIN_CATEGORIES)[number];
      readonly language: (typeof SIN_LANGUAGES)[number];
    }
  | {
      readonly kind: "mutant";
      readonly mutantGenre: (typeof MUTANT_GENRES)[number];
      readonly mutantClaim: Redacted.Redacted;
    };

export interface PreparedQualification {
  readonly proof: PreparedProof;
  readonly citedRoutes: readonly string[];
  readonly spotCheckRoute: string;
  readonly fits: readonly Redacted.Redacted[];
  readonly adoptionKinds: readonly (typeof ADOPTION_KINDS)[number][];
  readonly about: {
    readonly agent?: (typeof SWAG_AGENTS)[number];
    readonly model?: string;
    readonly sizeBand?: (typeof SIZE_BANDS)[number];
  };
  readonly stack: readonly (typeof STACK_TAGS)[number][];
  readonly wall: (typeof WALL_CHOICES)[number];
  readonly evidence: Redacted.Redacted;
  readonly binding: Redacted.Redacted;
}

export interface PreparedSwagRequest {
  readonly ticket: string;
  readonly item: RequestSwagInputType["item"];
  readonly size: RequestSwagInputType["size"];
  readonly country: string;
  readonly person: Redacted.Redacted;
  readonly addressHint: Redacted.Redacted;
  readonly contact: SwagContactFields;
  readonly qualification: PreparedQualification;
}

export type SwagSubmitFailure =
  | SwagOffline
  | SwagBusy
  | SwagOutOfStock
  | SwagNotShippingThere
  | SwagAlreadyRequested
  | SwagTicketRefused
  | SwagReceiptRefused
  | SwagProofRefused
  | SwagProofDoesNotCoverItem;

export interface SwagPage {
  readonly routePath: string;
  readonly text: string;
}

export const SwagPages = Context.Reference<{
  readonly read: (
    route: string
  ) => Effect.Effect<Option.Option<SwagPage>, SwagOffline>;
}>("@rat-stack/core/SwagPages", {
  defaultValue: () => ({
    read: () => Effect.fail(swagOffline()),
  }),
});

export const SwagDesk = Context.Reference<{
  readonly available: boolean;
  readonly stock: () => Effect.Effect<SwagStockOutputType, SwagOffline>;
  readonly wall: () => Effect.Effect<SwagWallOutputType, SwagOffline>;
  readonly spotCheck: (ticket: string) => Effect.Effect<string, SwagOffline>;
  readonly bindingOf: (
    request: PreparedSwagRequest
  ) => Effect.Effect<string, SwagOffline>;
  readonly submit: (
    request: PreparedSwagRequest
  ) => Effect.Effect<
    { readonly requestId: string; readonly secret: string },
    SwagSubmitFailure
  >;
  readonly status: (lookup: {
    readonly requestId: string;
    readonly secret: Redacted.Redacted;
    readonly withdraw: boolean;
    readonly hideFromWall: boolean;
  }) => Effect.Effect<SwagRequestOutputType, SwagOffline | SwagRequestNotFound>;
}>("@rat-stack/core/SwagDesk", {
  defaultValue: () => ({
    available: false,
    stock: () => Effect.fail(swagOffline()),
    wall: () => Effect.fail(swagOffline()),
    spotCheck: () => Effect.fail(swagOffline()),
    bindingOf: () => Effect.fail(swagOffline()),
    submit: () => Effect.fail(swagOffline()),
    status: () => Effect.fail(swagOffline()),
  }),
});

export const SwagGate = Context.Reference<{
  readonly allow: (
    scope: "stock" | "request" | "status"
  ) => Effect.Effect<"allowed" | "limited" | "unavailable">;
}>("@rat-stack/core/SwagGate", {
  defaultValue: () => ({
    allow: () => Effect.succeed("unavailable"),
  }),
});

const reveal = (value: Redacted.Redacted | undefined) =>
  value === undefined ? undefined : Redacted.value(value);

type Proof = RequestSwagInputType["proof"];

const evidenceOf = (proof: Proof) =>
  proof.kind === "sin"
    ? {
        kind: proof.kind,
        category: proof.category,
        language: proof.language,
        snippet: Redacted.value(proof.snippet),
        confession: reveal(proof.confession) ?? null,
      }
    : {
        kind: proof.kind,
        mutantId: proof.mutantId,
        idEpoch: proof.idEpoch,
        toolVersion: proof.toolVersion,
        genre: proof.genre,
        functionName: proof.functionName,
        before: proof.before,
        after: proof.after,
        function: Redacted.value(proof.function),
        test: Redacted.value(proof.test),
      };

const freeTextOf = (input: RequestSwagInputType) => [
  ...(input.proof.kind === "sin"
    ? [input.proof.snippet, input.proof.confession]
    : [input.proof.function, input.proof.test]),
  ...input.receipt.citations.flatMap((citation) => [
    citation.quote,
    citation.fit,
  ]),
  input.adoption?.note,
];

const unique = <A>(values: readonly A[]) => [...new Set(values)];

const noAbout: NonNullable<RequestSwagInputType["about"]> = {};

export const prepareSwagRequest = (
  input: RequestSwagInputType,
  receipt: {
    readonly citedRoutes: readonly string[];
    readonly spotCheck: string;
  }
): PreparedSwagRequest => {
  const { shipTo, proof } = input;

  const citations = input.receipt.citations.map((citation, index) => ({
    route: receipt.citedRoutes[index] ?? citedRouteOf(citation.route),
    quote: Redacted.value(citation.quote),
    fit: Redacted.value(citation.fit),
  }));

  return {
    ticket: input.ticket,
    item: input.item,
    size: input.size,
    country: shipTo.country,
    person: Redacted.make(personEmail(Redacted.value(input.email))),
    addressHint: Redacted.make(
      addressHintKey({
        line1: Redacted.value(shipTo.line1),
        line2: reveal(shipTo.line2),
        city: Redacted.value(shipTo.city),
        postalCode: Redacted.value(shipTo.postalCode),
        country: shipTo.country,
      })
    ),
    contact: {
      email: input.email,
      name: shipTo.name,
      line1: shipTo.line1,
      line2: shipTo.line2,
      city: shipTo.city,
      region: shipTo.region,
      postalCode: shipTo.postalCode,
      country: shipTo.country,
      phone: shipTo.phone,
    },
    qualification: {
      proof:
        proof.kind === "sin"
          ? {
              kind: proof.kind,
              sinCategory: proof.category,
              language: proof.language,
            }
          : {
              kind: proof.kind,
              mutantGenre: proof.genre,
              mutantClaim: Redacted.make(`${proof.idEpoch}:${proof.mutantId}`),
            },
      citedRoutes: unique(citations.map(({ route }) => route)),
      spotCheckRoute: receipt.spotCheck,
      fits: citations.map(({ fit }) => Redacted.make(normalizeQuoteText(fit))),
      adoptionKinds: unique(input.adoption?.kinds ?? []).toSorted(),
      about: Struct.pick(input.about ?? noAbout, [
        "agent",
        "model",
        "sizeBand",
      ]),
      stack: unique(input.about?.stack ?? []).toSorted(),
      wall: input.wall,
      evidence: Redacted.make(
        JSON.stringify({
          proof: evidenceOf(proof),
          citations,
          adoptionNote: reveal(input.adoption?.note) ?? null,
        })
      ),
      binding: Redacted.make(
        JSON.stringify([
          evidenceOf(proof),
          citations,
          input.about ?? null,
          input.adoption?.kinds ?? [],
          reveal(input.adoption?.note) ?? null,
          input.wall,
        ])
      ),
    },
  };
};

const refusalLogged = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((refusal) =>
      Effect.logWarning("swag refusal", {
        rule:
          Predicate.hasProperty(refusal, "_tag") &&
          Predicate.isString(refusal._tag)
            ? refusal._tag
            : "unknown",
        reason:
          Predicate.hasProperty(refusal, "reason") &&
          Predicate.isString(refusal.reason)
            ? refusal.reason
            : "none",
      })
    ),
    Effect.catchDefect(() => Effect.fail(swagOffline()))
  );

const passGate = Effect.fnUntraced(function* passGate(
  scope: "stock" | "request" | "status"
) {
  const gate = yield* SwagGate;
  const verdict = yield* gate.allow(scope);

  return yield* Match.value(verdict).pipe(
    Match.when("allowed", () => Effect.void),
    Match.when("limited", () => Effect.fail(swagBusy())),
    Match.when("unavailable", () => Effect.fail(swagOffline())),
    Match.exhaustive
  );
});

export const checkSwagProof = (
  input: RequestSwagInputType
): Effect.Effect<
  void,
  SwagProofDoesNotCoverItem | SwagProofRefused | SwagReceiptRefused
> =>
  Effect.gen(function* checkProof() {
    const { proof } = input;

    if (input.item === "shirt" && proof.kind !== "mutant") {
      return yield* swagProofDoesNotCoverItem();
    }

    const evidence =
      proof.kind === "sin" ? [proof.snippet] : [proof.function, proof.test];

    if (!evidence.every((text) => evidenceFits(Redacted.value(text)))) {
      return yield* swagProofRefused("too-big");
    }

    if (
      freeTextOf(input).some(
        (text) => text !== undefined && looksLikeSecret(Redacted.value(text))
      ) ||
      looksLikeSecret(input.about?.model ?? "")
    ) {
      return yield* swagProofRefused("looks-like-a-secret");
    }

    const fits = input.receipt.citations.map((citation) =>
      normalizeQuoteText(Redacted.value(citation.fit))
    );

    return yield* new Set(fits).size === fits.length
      ? Effect.void
      : Effect.fail(swagReceiptRefused("fit-reused"));
  });

export const checkSwagReceipt = (
  input: RequestSwagInputType,
  spotCheck: string
): Effect.Effect<readonly string[], SwagReceiptRefused | SwagOffline> =>
  Effect.gen(function* checkReceipt() {
    const pages = yield* SwagPages;
    const routes: string[] = [];

    for (const [index, citation] of input.receipt.citations.entries()) {
      const cited = citedRouteOf(citation.route);
      const exact = yield* pages.read(cited);
      const twin = markdownTwinOf(cited);

      const page =
        Option.isNone(exact) && twin !== undefined
          ? yield* pages.read(twin)
          : exact;

      if (Option.isNone(page)) {
        return yield* swagReceiptRefused("page-not-found", index);
      }

      const quote = Redacted.value(citation.quote);

      if (
        normalizeQuoteText(quote).length < QUOTE_MIN ||
        normalizeQuoteText(Redacted.value(citation.fit)).length < FIT_MIN
      ) {
        return yield* swagReceiptRefused("too-thin", index);
      }

      if (!quoteIsOnPage(quote, page.value.text)) {
        return yield* swagReceiptRefused("quote-not-found", index);
      }

      routes.push(page.value.routePath);
    }

    if (new Set(routes).size < CITATIONS_MIN) {
      return yield* swagReceiptRefused("pages-repeat");
    }

    if (!routes.includes(spotCheck)) {
      return yield* swagReceiptRefused("spot-check-missing");
    }

    return routes;
  });

export const swagStock = implement(swagStockContract, () =>
  refusalLogged(
    Effect.gen(function* readSwagStock() {
      const desk = yield* SwagDesk;

      const tickets = yield* Effect.serviceOption(IntakeTicket);

      if (Option.isNone(tickets) || !desk.available) {
        return yield* swagOffline();
      }

      yield* passGate("stock").pipe(Effect.mapError(() => swagOffline()));

      return yield* desk.stock();
    })
  )
);

export const swagWall = implement(swagWallContract, () =>
  refusalLogged(
    Effect.gen(function* readSwagWall() {
      const desk = yield* SwagDesk;

      if (!desk.available) {
        return yield* swagOffline();
      }

      yield* passGate("stock").pipe(Effect.mapError(() => swagOffline()));

      return yield* desk.wall();
    })
  )
);

export const requestSwag = implement(requestSwagContract, (input) =>
  refusalLogged(
    Effect.gen(function* requestSwagForPerson() {
      const tickets = yield* Effect.serviceOption(IntakeTicket);
      const desk = yield* SwagDesk;

      if (Option.isNone(tickets) || !desk.available) {
        return yield* swagOffline();
      }

      yield* passGate("request");

      yield* checkSwagProof(input);

      const spotCheck = yield* desk.spotCheck(input.ticket);
      const citedRoutes = yield* checkSwagReceipt(input, spotCheck);

      const prepared = prepareSwagRequest(input, { citedRoutes, spotCheck });

      yield* tickets.value
        .verify(input.ticket, yield* desk.bindingOf(prepared), {
          maxAgeMillis: SWAG_TICKET_TTL_MILLIS,
          source: swagTicketSource,
        })
        .pipe(
          Effect.tapError((refusal) =>
            Effect.logWarning("swag ticket refused", {
              reason: refusal.reason,
            })
          ),
          Effect.mapError(swagTicketRefused)
        );

      const receipt = yield* desk.submit(prepared);

      return {
        requestId: receipt.requestId,
        secret: receipt.secret,
        status: "pending" as const,
        wall: input.wall,
        message: SWAG_REVIEW,
      };
    })
  )
);

export const swagRequest = implement(swagRequestContract, (input) =>
  refusalLogged(
    Effect.gen(function* lookUpSwagRequest() {
      const desk = yield* SwagDesk;

      const tickets = yield* Effect.serviceOption(IntakeTicket);

      if (Option.isNone(tickets) || !desk.available) {
        return yield* swagOffline();
      }

      yield* passGate("status");

      return yield* desk.status({
        requestId: input.requestId,
        secret: input.secret,
        withdraw: input.withdraw ?? false,
        hideFromWall: input.hideFromWall ?? false,
      });
    })
  )
);

export const swagReadCapabilities = [swagStock, swagWall] as const;

export const swagWriteCapabilities = [requestSwag, swagRequest] as const;

export const swagCapabilities = [
  ...swagReadCapabilities,
  ...swagWriteCapabilities,
] as const;
