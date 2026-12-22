import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Predicate, Schema } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { siteTarpit } from "../../src/tarpit.js";

interface Ledger {
  readonly prepare: (sql: string) => {
    readonly all: () => Promise<{ readonly results: readonly unknown[] }>;
  };
}

const isLedger = (input: unknown): input is Ledger =>
  Predicate.hasProperty(input, "prepare");

const Bindings = Schema.Struct({ TarpitLedger: Schema.declare(isLedger) });

export default class TarpitWorker extends Cloudflare.Worker<TarpitWorker>()(
  "TarpitWorker",
  {
    compatibility: { date: "2026-05-28" },
    dev: { port: 0 },
    main: import.meta.url,
  },
  Effect.gen(function* siteBehindTarpit() {
    const environment = yield* Cloudflare.WorkerEnvironment;
    const protect = yield* siteTarpit;

    const site = Effect.gen(function* site() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const { pathname } = new URL(request.url, "https://ratstack.sh");

      if (pathname !== "/fixture/hits") {
        return HttpServerResponse.text(`site ${pathname}`);
      }

      const { TarpitLedger } = yield* Schema.decodeUnknownEffect(Bindings)(
        environment
      ).pipe(Effect.orDie);

      const { results } = yield* Effect.promise(() =>
        TarpitLedger.prepare("select * from tarpit_hit").all()
      );

      return HttpServerResponse.jsonUnsafe(results);
    });

    return { fetch: protect(site) };
  })
) {}
