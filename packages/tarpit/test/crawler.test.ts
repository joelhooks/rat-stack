import { expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import * as TestClock from "effect/testing/TestClock";

import {
  CrawlerVerifier,
  crawlerRangesWarning,
  warnStaleCrawlerRanges,
} from "../src/crawler.ts";
import { DAY_MILLIS, recordTelemetry } from "./fixtures/host.ts";

const classified = [
  ["66.249.64.0", "google"],
  ["66.249.79.255", "google"],
  ["2001:4860:4801:10:ffff:ffff:ffff:ffff", "google"],
  ["::ffff:66.249.66.1", "google"],
  ["157.55.39.255", "bing"],
  ["157.55.40.0", null],
  ["2001:4860:4860::8888", null],
  ["203.0.113.9", null],
  ["66.249.66", null],
  ["66.249.66.1.evil", null],
  ["66.249.66.256", null],
  ["2001:4860:4801:10::1::2", null],
  ["", null],
] as const;

it.effect(
  "an address belongs to a crawler only inside its published range",
  () =>
    Effect.gen(function* rangeEdges() {
      const { classify } = yield* CrawlerVerifier;

      for (const [address, crawler] of classified) {
        expect(Option.getOrNull(classify(address)), address).toBe(crawler);
      }
    }).pipe(Effect.provide(CrawlerVerifier.bundled))
);

it.effect("ranges warn once they are more than 14 days old", () => {
  const { layer, logs } = recordTelemetry();

  return Effect.gen(function* staleRanges() {
    const checked = Date.UTC(2026, 11, 1);

    const age = (days: number) =>
      crawlerRangesWarning(checked + days * DAY_MILLIS, "2026-12-01");

    expect(Option.isNone(age(14))).toBe(true);
    expect(Option.getOrThrow(age(15))).toContain("15 days old");

    yield* TestClock.setTime(Date.UTC(2026, 11, 23));
    yield* warnStaleCrawlerRanges();
    expect(logs).toHaveLength(0);

    yield* TestClock.setTime(Date.UTC(2028, 0, 1));
    yield* warnStaleCrawlerRanges();
    expect(logs).toHaveLength(1);
  }).pipe(Effect.provide(layer));
});
