import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Ref } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { FakeLedger, fakePorts } from "../src/fake.ts";
import { protectHttpApp } from "../src/http-app.ts";
import { CanaryEventSink } from "../src/ports.ts";
import {
  ask,
  askAndSettle,
  freshPorts,
  hostRequest,
  mount,
  visitor,
} from "./fixtures/host.ts";

const attempts = FakeLedger.use(Ref.get).pipe(
  Effect.map((state) => state.attempts)
);

it.effect("a decoy reply is ready before its single ledger write", () =>
  Effect.gen(function* writeAfterReply() {
    const tarpit = yield* mount();
    const reply = yield* ask(tarpit, hostRequest("/.env"));

    expect(reply.status).toBe(200);
    expect(yield* attempts).toBe(0);

    yield* reply.background;
    expect(yield* attempts).toBe(1);
  }).pipe(freshPorts())
);

it.effect("a ledger that never answers cannot hold the reply", () =>
  Effect.gen(function* hungLedger() {
    const reply = yield* ask(yield* mount(), hostRequest("/terraform.tfstate"));
    expect(reply.status).toBe(200);
  }).pipe(
    Effect.provide(
      Layer.merge(
        fakePorts(),
        Layer.succeed(
          CanaryEventSink,
          CanaryEventSink.of({
            alarm: Effect.fnUntraced(function* alarm() {
              return yield* Effect.never;
            }),
            record: Effect.fnUntraced(function* record() {
              return yield* Effect.never;
            }),
          })
        )
      )
    )
  )
);

it.effect("crawlers get a plain 404 and no ledger write", () =>
  Effect.gen(function* crawlers() {
    const tarpit = yield* mount();

    const crawlerFacts = [
      { ...visitor, address: Option.some("66.249.66.1") },
      { ...visitor, address: Option.some("2001:4860:4801:10::1") },
      { ...visitor, address: Option.some("157.55.39.1") },
      { ...visitor, forwarded: ["198.51.100.4", "66.249.66.1"] },
    ];

    for (const client of crawlerFacts) {
      const reply = yield* askAndSettle(tarpit, hostRequest("/.env"), client);

      expect([reply.status, reply.body]).toEqual([404, ""]);
    }

    expect(yield* attempts).toBe(0);
    yield* askAndSettle(tarpit, hostRequest("/.env"));
    expect(yield* attempts).toBe(1);
  }).pipe(freshPorts())
);

it.effect(
  "a host request passes through untouched, with no background work",
  () =>
    Effect.gen(function* hostTraffic() {
      const tarpit = yield* mount();
      const scheduled = yield* Ref.make(0);

      const protect = protectHttpApp(tarpit, {
        clientFacts: () => visitor,
        inBackground: () => Ref.update(scheduled, (count) => count + 1),
      });

      const page = HttpServerResponse.text("host page", {
        headers: { "x-host": "yes" },
      });

      const fetchPath = (path: string) =>
        protect(Effect.succeed(page)).pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(hostRequest(path))
          )
        );

      for (const path of [
        "/",
        "/about",
        "/admin",
        "/.well-known/security.txt",
      ]) {
        expect(yield* fetchPath(path)).toBe(page);
      }

      expect(yield* Ref.get(scheduled)).toBe(0);
      expect(yield* attempts).toBe(0);

      const decoy = yield* fetchPath("/.env");
      expect(decoy).not.toBe(page);
      expect(decoy.headers["x-robots-tag"]).toBe("noindex, nofollow");
      expect(yield* Ref.get(scheduled)).toBe(1);
    }).pipe(freshPorts())
);
