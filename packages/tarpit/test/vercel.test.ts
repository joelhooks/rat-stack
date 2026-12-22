import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Redacted, Ref, Result } from "effect";

import { DailyBudget } from "../src/budget.ts";
import { FakeLedger, fakeKey, fakeSink } from "../src/fake.ts";
import {
  vercelClientFacts,
  vercelHandler,
  vercelRewrites,
} from "../src/vercel.ts";

const proxy = { name: "x-proxy-proof", value: Redacted.make("synthetic") };

const openHandler = Effect.fnUntraced(function* openHandler() {
  const ledger = Context.get(yield* Layer.build(FakeLedger.layer), FakeLedger);
  const settling: Promise<void>[] = [];

  const respond = vercelHandler({
    budget: DailyBudget.isolate(),
    key: fakeKey,
    sink: fakeSink().pipe(Layer.provide(Layer.succeed(FakeLedger, ledger))),
    stage: "game",
    trustedProxyHeader: proxy,
    waitUntil: (settled) => {
      settling.push(settled);
    },
  });

  const send = (path: string, headers: Readonly<Record<string, string>> = {}) =>
    Effect.promise(() =>
      respond(
        new Request(new URL(path, "https://app.example.invalid"), { headers })
      )
    );

  const hits = Effect.promise(() => Promise.all(settling)).pipe(
    Effect.andThen(Ref.get(ledger)),
    Effect.map((state) => state.hits)
  );

  return { hits, send };
});

it("rewrites are one exact entry per decoy", () => {
  expect(
    vercelRewrites({
      decoys: ["/.env", "/internal/archive"],
      destination: "/api/tarpit",
    })
  ).toEqual(
    Result.succeed([
      { destination: "/api/tarpit?tarpit-path=%2F.env", source: "/.env" },
      {
        destination: "/api/tarpit?tarpit-path=%2Finternal%2Farchive",
        source: "/internal/archive",
      },
    ])
  );
});

it("rewrites refuse .well-known and anything unlisted", () => {
  const refusals = [
    "/.well-known/security.txt",
    "/%2Ewell-known/acme-challenge/x",
    "//.WELL-KNOWN/",
    "/:path*",
    "/.env.example",
    "/",
  ].map((source) =>
    vercelRewrites({
      decoys: ["/.env", source],
      destination: "/api/tarpit",
    }).pipe(
      Result.match({
        onFailure: ({ reason }) => reason,
        onSuccess: () => "accepted",
      })
    )
  );

  expect(refusals).toEqual([
    "well-known",
    "well-known",
    "well-known",
    "unlisted",
    "unlisted",
    "unlisted",
  ]);
});

it.effect("a rewritten request reaches its decoy with its own query", () =>
  Effect.gen(function* rewritten() {
    const { hits, send } = yield* openHandler();
    const env = yield* send("/api/tarpit?tarpit-path=%2F.env");
    const direct = yield* send("/.git/HEAD");

    const maze = yield* send(
      "/api/tarpit?tarpit-path=%2Finternal%2Farchive&ref=forged"
    );

    const unknown = yield* send("/api/tarpit?tarpit-path=%2Fadmin");

    expect(yield* Effect.promise(() => env.text())).toContain("RELAY_");
    expect(yield* Effect.promise(() => direct.text())).toContain("refs/heads");
    expect([maze.status, unknown.status]).toEqual([404, 404]);
    expect((yield* hits).map(({ decoy }) => decoy).toSorted()).toEqual([
      "/.env",
      "/.git/HEAD",
      "/internal/archive",
    ]);
  })
);

it.effect(
  "a forwarded address is untrusted until the proxy proves itself",
  () =>
    Effect.gen(function* forwardedTrust() {
      const { hits, send } = yield* openHandler();
      const forwarded = { "x-forwarded-for": "198.51.100.4, 203.0.113.9" };

      yield* send("/.env", forwarded);
      yield* send("/.env", { ...forwarded, "x-proxy-proof": "guess" });
      yield* send("/.env", { ...forwarded, "x-proxy-proof": "synthetic" });

      expect(
        (yield* hits).map(({ addressTrust }) => addressTrust).toSorted()
      ).toEqual(["trusted", "untrusted", "untrusted"]);

      const unset = { name: "x-proxy-proof", value: Redacted.make("") };
      const bare = new Request("https://app.example.invalid/.env");
      expect(vercelClientFacts(bare, unset).addressTrust).toBe("untrusted");
    })
);

it.effect("any forwarded crawler address skips the decoy, even unproven", () =>
  Effect.gen(function* forwardedCrawler() {
    const { hits, send } = yield* openHandler();

    const reply = yield* send("/.env", {
      "x-forwarded-for": "198.51.100.4, 66.249.66.1",
    });

    expect(reply.status).toBe(404);
    expect(yield* hits).toEqual([]);
  })
);
