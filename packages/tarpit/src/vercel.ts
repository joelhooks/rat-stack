import {
  Context,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";
import * as Mac from "effect/crypto/Mac";

import type { DailyBudget } from "./budget.ts";
import { CrawlerVerifier } from "./crawler.ts";
import {
  DecoyPath,
  decoyPaths,
  defaultDecoyPaths,
  normalizePath,
} from "./decoys.ts";
import type { CanaryHmacKey } from "./key.ts";
import type { VercelRewriteOptions } from "./options.ts";
import type { CanaryEventSink, TarpitStage } from "./ports.ts";
import { notFoundReply } from "./reply.ts";
import { RewriteRefused } from "./rewrite-refused.ts";
import { mountTarpit, webCryptoLayer } from "./tarpit.ts";
import type { ClientFacts, Tarpit } from "./tarpit.ts";
import { DailyVisitorSalt } from "./visitor.ts";

export const DECOY_PARAMETER = "tarpit-path";

const MAX_FORWARDED = 8;

export interface VercelRewrite {
  readonly destination: string;
  readonly source: typeof DecoyPath.Type;
}

const isDecoyPath = Schema.is(DecoyPath);

const rewriteFor = (
  source: string,
  destination: string
): Result.Result<VercelRewrite, RewriteRefused> => {
  if (normalizePath(source).startsWith("/.well-known")) {
    return Result.fail(new RewriteRefused({ reason: "well-known", source }));
  }

  if (!isDecoyPath(source)) {
    return Result.fail(new RewriteRefused({ reason: "unlisted", source }));
  }

  const separator = destination.includes("?") ? "&" : "?";

  return Result.succeed({
    destination: `${destination}${separator}${DECOY_PARAMETER}=${encodeURIComponent(source)}`,
    source,
  });
};

export const vercelRewrites = ({
  decoys = defaultDecoyPaths,
  destination,
}: VercelRewriteOptions) =>
  Result.all(decoys.map((source) => rewriteFor(source, destination)));

export interface TrustedProxyHeader {
  readonly name: string;
  readonly value: Redacted.Redacted;
}

export interface VercelTarpitOptions<E> {
  readonly budget: Layer.Layer<DailyBudget, E>;
  readonly decoys?: readonly (typeof DecoyPath.Type)[] | undefined;
  readonly key: Layer.Layer<CanaryHmacKey, E>;
  readonly sink: Layer.Layer<CanaryEventSink, E>;
  readonly stage: typeof TarpitStage.Type;
  readonly trustedProxyHeader?: TrustedProxyHeader | undefined;
  readonly visitorSalt?: Layer.Layer<DailyVisitorSalt> | undefined;
  readonly waitUntil?: ((settled: Promise<void>) => void) | undefined;
}

const encoder = new TextEncoder();

const forwardedAddresses = (request: Request) =>
  (request.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .slice(0, MAX_FORWARDED);

const provesProxy = (request: Request, { name, value }: TrustedProxyHeader) =>
  Redacted.value(value) !== "" &&
  Mac.timingSafeEqual(
    encoder.encode(request.headers.get(name) ?? ""),
    encoder.encode(Redacted.value(value))
  );

export const vercelClientFacts = (
  request: Request,
  trustedProxyHeader?: TrustedProxyHeader
): ClientFacts => {
  const forwarded = forwardedAddresses(request);

  return {
    address: Option.fromUndefinedOr(forwarded[0]),
    addressTrust:
      trustedProxyHeader !== undefined &&
      provesProxy(request, trustedProxyHeader)
        ? "trusted"
        : "untrusted",
    forwarded,
  };
};

const originalRequest = (request: Request) => {
  const url = new URL(request.url);

  const source = url.searchParams
    .getAll(DECOY_PARAMETER)
    .find((candidate) => decoyPaths.some((known) => known === candidate));

  if (source === undefined) {
    return request;
  }

  url.pathname = source;

  return new Request(url, request);
};

class MountedTarpit extends Context.Service<MountedTarpit, Tarpit>()(
  "@rat-stack/tarpit/vercel/MountedTarpit"
) {}

export const vercelHandler = <E>({
  budget,
  decoys,
  key,
  sink,
  stage,
  trustedProxyHeader,
  visitorSalt = DailyVisitorSalt.randomDaily.pipe(
    Layer.provide(webCryptoLayer)
  ),
  waitUntil,
}: VercelTarpitOptions<E>): ((request: Request) => Promise<Response>) => {
  const runtime = ManagedRuntime.make(
    Layer.effect(
      MountedTarpit,
      mountTarpit({ decoys, routes: { exact: [], prefixes: [] }, stage })
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          budget,
          key,
          sink,
          visitorSalt,
          CrawlerVerifier.bundled,
          webCryptoLayer
        )
      )
    )
  );

  const respond = Effect.fnUntraced(function* respond(request: Request) {
    const { handle } = yield* MountedTarpit;

    const reply = yield* handle(
      originalRequest(request),
      vercelClientFacts(request, trustedProxyHeader)
    );

    if (Option.isNone(reply)) {
      return notFoundReply();
    }

    if (waitUntil === undefined) {
      yield* reply.value.background;
    } else {
      waitUntil(runtime.runPromise(reply.value.background));
    }

    return reply.value.response;
  });

  return (request) => runtime.runPromise(respond(request));
};
