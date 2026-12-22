import { Clock, Effect, Layer, Option } from "effect";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { DailyBudget } from "./budget.ts";
import { findCanaries } from "./canary.ts";
import type { CanaryFacts } from "./canary.ts";
import { CrawlerVerifier } from "./crawler.ts";
import {
  DecoyCollision,
  decoyLookup,
  defaultDecoyPaths,
  findClashes,
} from "./decoys.ts";
import type { DecoyPath, HostRoutes } from "./decoys.ts";
import type { CanaryHmacKey } from "./key.ts";
import { CanaryEventSink } from "./ports.ts";
import type { AddressTrust, TarpitStage } from "./ports.ts";
import { observed, renderDecoy } from "./render.ts";
import type { Rendered } from "./render.ts";
import { guardedReply, notFoundReply } from "./reply.ts";
import { readBodyPrefix } from "./request-body.ts";
import { DailyVisitorSalt, visitorHash } from "./visitor.ts";

const DAY_MILLIS = 86_400_000;

type Decoy = typeof DecoyPath.Type;

type Stage = typeof TarpitStage.Type;

export interface ClientFacts {
  readonly address: Option.Option<string>;
  readonly addressTrust: typeof AddressTrust.Type;
  readonly forwarded: readonly string[];
}

export interface TarpitReply {
  readonly background: Effect.Effect<void>;
  readonly response: Response;
}

export interface TarpitOptions {
  readonly decoys?: readonly Decoy[] | undefined;
  readonly routes: HostRoutes;
  readonly stage: Stage;
}

export interface Tarpit {
  readonly handle: (
    request: Request,
    client: ClientFacts
  ) => Effect.Effect<Option.Option<TarpitReply>>;
}

export type TarpitPorts =
  | CanaryEventSink
  | CanaryHmacKey
  | CrawlerVerifier
  | DailyBudget
  | DailyVisitorSalt
  | Mac.Mac
  | SecureRandom.SecureRandom;

type HandleReason = "budget-closed" | "crawler" | (typeof observed)["outcome"];

export const epochDay = (millis: number) => Math.floor(millis / DAY_MILLIS);

const bareReply = Effect.fnUntraced(function* bareReply(reason: HandleReason) {
  yield* Effect.annotateCurrentSpan("tarpit.reason", reason);

  return {
    background: Effect.void,
    response: notFoundReply(),
  } satisfies TarpitReply;
});

const headerSources = (request: Request) =>
  ["authorization", "x-vault-token"].flatMap((name) =>
    Option.toArray(Option.fromNullishOr(request.headers.get(name)))
  );

const effectiveStage = (path: Decoy, stage: Stage) =>
  path === "/v1/sys/unseal" && stage === "decoys" ? "observe" : stage;

interface Sighting {
  readonly at: number;
  readonly client: ClientFacts;
  readonly path: Decoy;
  readonly rendered: Rendered;
  readonly returned: readonly CanaryFacts[];
}

export const checkRoutes = Effect.fnUntraced(function* checkRoutes(
  decoys: readonly Decoy[],
  routes: HostRoutes
) {
  const [first, ...rest] = findClashes(decoys, routes);

  if (first !== undefined) {
    return yield* new DecoyCollision({ clashes: [first, ...rest] });
  }

  return decoys;
});

export const mountTarpit = Effect.fn("Tarpit.mount")(function* mountTarpit({
  decoys = defaultDecoyPaths,
  routes,
  stage,
}: TarpitOptions) {
  const lookup = decoyLookup(yield* checkRoutes(decoys, routes));

  const ports = yield* Effect.context<
    CanaryHmacKey | DailyVisitorSalt | Mac.Mac | SecureRandom.SecureRandom
  >();

  const budget = yield* DailyBudget;
  const crawlers = yield* CrawlerVerifier;
  const random = yield* SecureRandom.SecureRandom;
  const salts = yield* DailyVisitorSalt;
  const sink = yield* CanaryEventSink;

  const settle = Effect.fn("Tarpit.settle", { root: true })(function* settle({
    at,
    client,
    path,
    rendered,
    returned,
  }: Sighting) {
    const day = epochDay(at);

    yield* Effect.annotateCurrentSpan("tarpit.decoy", path);

    const visitor = yield* visitorHash(client.address, day).pipe(
      Effect.provide(ports)
    );

    const { alarmWinner, hits } = yield* sink.record({
      addressTrust: client.addressTrust,
      at,
      day,
      decoy: path,
      id: yield* random.uuidV4(),
      outcome: rendered.outcome,
      planted: rendered.planted,
      returned,
      stage,
      visitor,
      visitorSalt: salts.mode,
    });

    yield* budget.settle(day, hits);

    if (alarmWinner) {
      yield* sink.alarm(day, hits);
    }
  });

  const settleQuietly = (sighting: Sighting) =>
    settle(sighting).pipe(
      Effect.catchTag(
        ["CanaryKeyRejected", "CryptoError", "LedgerUnavailable"],
        ({ _tag }) =>
          Effect.logWarning(
            `The tarpit could not settle a hit (${_tag}). This isolate stops serving decoys once its unsettled hits run out. Fix: check the ledger behind \`CanaryEventSink\`.`
          )
      )
    );

  const isCrawler = ({ address, forwarded }: ClientFacts) =>
    [...Option.toArray(address), ...forwarded].some((candidate) =>
      Option.isSome(crawlers.classify(candidate))
    );

  const render = Effect.fnUntraced(function* render(
    path: Decoy,
    request: Request,
    day: number
  ) {
    const body = yield* readBodyPrefix(request);
    const returned = yield* findCanaries([...headerSources(request), body]);

    const rendered =
      effectiveStage(path, stage) === "observe"
        ? observed
        : yield* renderDecoy(path, {
            body,
            day,
            refs: new URL(request.url).searchParams.getAll("ref"),
          });

    return { rendered, returned };
  }, Effect.provide(ports));

  const serve = Effect.fn("Tarpit.handle")(function* serve(
    path: Decoy,
    request: Request,
    client: ClientFacts
  ) {
    yield* Effect.annotateCurrentSpan({
      "tarpit.decoy": path,
      "tarpit.stage": stage,
    });

    const at = yield* Clock.currentTimeMillis;
    const day = epochDay(at);

    if (!(yield* budget.isOpen(day))) {
      return yield* bareReply("budget-closed");
    }

    if (isCrawler(client)) {
      return yield* bareReply("crawler");
    }

    const { rendered, returned } = yield* render(path, request, day);

    if (!(yield* budget.begin(day))) {
      return yield* bareReply("budget-closed");
    }

    yield* Effect.annotateCurrentSpan("tarpit.reason", rendered.outcome);

    const cause = yield* Effect.currentSpan.pipe(Effect.option);

    const background = settleQuietly({ at, client, path, rendered, returned });

    return {
      background: Option.match(cause, {
        onNone: () => background,
        onSome: (span) => Effect.linkSpans(background, span),
      }),
      response: guardedReply(rendered.parts),
    } satisfies TarpitReply;
  });

  const serveQuietly = (path: Decoy, request: Request, client: ClientFacts) =>
    serve(path, request, client).pipe(
      Effect.catchTag(["CanaryKeyRejected", "CryptoError"], ({ _tag }) =>
        Effect.logWarning(
          `The tarpit could not build a decoy (${_tag}) and answered 404. Fix: check \`CanaryHmacKey\`.`
        ).pipe(
          Effect.as({
            background: Effect.void,
            response: notFoundReply(),
          } satisfies TarpitReply)
        )
      )
    );

  const handle: Tarpit["handle"] = (request, client) =>
    lookup(request.method, new URL(request.url).pathname).pipe(
      Option.match({
        onNone: () => Effect.succeedNone,
        onSome: (path) => Effect.asSome(serveQuietly(path, request, client)),
      })
    );

  return { handle };
});

export const webCryptoLayer = Layer.provideMerge(
  Mac.layerWebCrypto,
  SecureRandom.layerWebCrypto
);
