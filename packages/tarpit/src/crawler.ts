import { Clock, Context, DateTime, Effect, Layer, Option } from "effect";

import { CRAWLER_RANGES_CHECKED_AT, crawlerRanges } from "./crawler-ranges.ts";
import { addressBits, rangeBits } from "./ip.ts";

export type Crawler = "bing" | "google";

const STALE_AFTER_DAYS = 14;

const DAY_MILLIS = 86_400_000;

const compileRanges = (ranges: readonly string[]) =>
  ranges.flatMap((range) => Option.toArray(rangeBits(range)));

const compiled = [
  { crawler: "google", ranges: compileRanges(crawlerRanges.google) },
  { crawler: "bing", ranges: compileRanges(crawlerRanges.bing) },
] as const;

const classifyBundled = (address: string): Option.Option<Crawler> =>
  addressBits(address).pipe(
    Option.flatMap((bits) =>
      Option.fromUndefinedOr(
        compiled.find(({ ranges }) =>
          ranges.some(
            ({ family, prefix }) =>
              family === bits.length && bits.startsWith(prefix)
          )
        )
      )
    ),
    Option.map(({ crawler }) => crawler)
  );

export class CrawlerVerifier extends Context.Service<
  CrawlerVerifier,
  { readonly classify: (address: string) => Option.Option<Crawler> }
>()("@rat-stack/tarpit/crawler/CrawlerVerifier") {
  static readonly bundled = Layer.succeed(
    CrawlerVerifier,
    CrawlerVerifier.of({ classify: classifyBundled })
  );
}

export const crawlerRangesWarning = (
  now: number,
  checkedAt: string = CRAWLER_RANGES_CHECKED_AT
) => {
  const checked = DateTime.toEpochMillis(DateTime.makeUnsafe(checkedAt));
  const age = Math.floor((now - checked) / DAY_MILLIS);

  return age > STALE_AFTER_DAYS
    ? Option.some(
        `The bundled crawler ranges are ${age} days old. A new Googlebot or Bingbot address would be served decoys. Fix: refresh \`packages/tarpit/src/crawler-ranges.ts\`.`
      )
    : Option.none();
};

export const warnStaleCrawlerRanges = Effect.fn(
  "Tarpit.warnStaleCrawlerRanges"
)(function* warnStaleCrawlerRanges() {
  const warning = crawlerRangesWarning(yield* Clock.currentTimeMillis);

  if (Option.isSome(warning)) {
    yield* Effect.logWarning(warning.value);
  }
});
