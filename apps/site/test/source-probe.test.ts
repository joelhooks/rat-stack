import { once } from "node:events";

import { expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  probeSourceWith,
  SOURCE_PROBE_TIMEOUT_MILLIS,
} from "../src/suggestions/suggest-request.js";
import type { SourceFetch } from "../src/suggestions/suggest-request.js";

interface Seen {
  readonly method: string;
  readonly range: string | null;
  readonly redirect: Request["redirect"];
  readonly url: string;
}

const recorder = (
  answer: (request: Request) => { status: number; location?: string }
) => {
  const seen: Seen[] = [];
  const cancelled: string[] = [];

  const send: SourceFetch = (request) => {
    seen.push({
      method: request.method,
      range: request.headers.get("range"),
      redirect: request.redirect,
      url: request.url,
    });

    const { location, status } = answer(request);

    const body = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelled.push(`${request.method} ${request.url}`);
      },
      pull: (controller) => {
        controller.enqueue(new Uint8Array(1024));
      },
    });

    return Promise.resolve(
      new Response(status === 204 || status === 304 ? null : body, {
        headers: location === undefined ? {} : { location },
        status,
      })
    );
  };

  return { cancelled, seen, send };
};

it.effect(
  "probes with HEAD, falls back to a one-byte GET and cancels every body",
  () =>
    Effect.gen(function* headThenRange() {
      const { cancelled, seen, send } = recorder((request) => ({
        status: request.method === "HEAD" ? 405 : 206,
      }));

      expect(yield* probeSourceWith(send)("https://example.com/big.iso")).toBe(
        true
      );
      expect(seen).toEqual([
        {
          method: "HEAD",
          range: null,
          redirect: "manual",
          url: "https://example.com/big.iso",
        },
        {
          method: "GET",
          range: "bytes=0-0",
          redirect: "manual",
          url: "https://example.com/big.iso",
        },
      ]);
      expect(cancelled).toEqual([
        "HEAD https://example.com/big.iso",
        "GET https://example.com/big.iso",
      ]);
    })
);

it.effect(
  "follows a public redirect but never requests a private, tailnet or self target",
  () =>
    Effect.gen(function* refusesPrivateHops() {
      for (const target of [
        "http://169.254.169.254/latest/meta-data",
        "https://localhost./admin",
        "https://box.example-tailnet.ts.net/",
        "https://ratstack.sh/llms-full.txt",
        "https://example.com:8443/",
      ]) {
        const { seen, send } = recorder((request) =>
          request.url === "https://example.com/start"
            ? { location: "/next", status: 301 }
            : { location: target, status: 302 }
        );

        expect(yield* probeSourceWith(send)("https://example.com/start")).toBe(
          false
        );
        expect(seen.map(({ url }) => url)).toEqual([
          "https://example.com/start",
          "https://example.com/next",
        ]);
      }
    })
);

it.effect("aborts a probe that outlives its timeout", () =>
  Effect.gen(function* abortsOnTimeout() {
    const signals: AbortSignal[] = [];

    const send: SourceFetch = (_request, signal) => {
      signals.push(signal);

      return once(signal, "abort").then(() => {
        throw new Error("aborted");
      });
    };

    const probe = yield* Effect.forkChild(
      probeSourceWith(send)("https://slow.example.com/")
    );

    yield* TestClock.adjust(SOURCE_PROBE_TIMEOUT_MILLIS);

    expect(yield* Fiber.join(probe)).toBe(false);
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
  })
);
