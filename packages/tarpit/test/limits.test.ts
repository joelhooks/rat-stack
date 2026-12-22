import { expect, it } from "@effect/vitest";
import { Effect, Option, Ref } from "effect";

import { mintCanary } from "../src/canary.ts";
import { FakeLedger } from "../src/fake.ts";
import {
  askAndSettle,
  freshPorts,
  hostRequest,
  mount,
  post,
} from "./fixtures/host.ts";

const PREFIX_BYTES = 4096;

const TOKEN_LENGTH = 27;

const lastReturned = FakeLedger.use(Ref.get).pipe(
  Effect.map(({ hits }) => hits.at(-1)?.returned.map(({ nonce }) => nonce))
);

it.effect("a returned canary counts only inside the first 4 KB", () =>
  Effect.gen(function* bodyPrefix() {
    const tarpit = yield* mount();
    const token = yield* mintCanary({ day: 20_000, kind: "ops", nonce: 11 });

    const returnedAt = Effect.fnUntraced(function* returnedAt(offset: number) {
      yield* askAndSettle(
        tarpit,
        post("/v1/sys/unseal", `${" ".repeat(offset)}${token}`)
      );

      return yield* lastReturned;
    });

    expect(yield* returnedAt(PREFIX_BYTES - TOKEN_LENGTH)).toEqual([11]);
    expect(yield* returnedAt(PREFIX_BYTES - TOKEN_LENGTH + 1)).toEqual([]);
  }).pipe(freshPorts())
);

it.effect("one request can return at most four canaries", () =>
  Effect.gen(function* candidateLimit() {
    const tarpit = yield* mount();

    const tokens = yield* Effect.forEach([1, 2, 3, 4, 5, 6], (nonce) =>
      mintCanary({ day: 20_000, kind: "state", nonce })
    );

    yield* askAndSettle(tarpit, post("/v1/sys/unseal", tokens.join(" ")));
    expect(yield* lastReturned).toEqual([1, 2, 3, 4]);
  }).pipe(freshPorts())
);

it.effect("an endless body stops being read and is cancelled", () =>
  Effect.gen(function* endlessBody() {
    const tarpit = yield* mount();
    let pulled = 0;
    let cancelled = false;

    const body = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelled = true;
      },
      pull: (controller) => {
        pulled += 1;
        controller.enqueue(new Uint8Array([32]));
      },
    });

    yield* askAndSettle(
      tarpit,
      hostRequest("/v1/sys/unseal", { body, duplex: "half", method: "POST" })
    );

    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(20);
  }).pipe(freshPorts())
);

it.effect("a decoy answers only its own methods", () =>
  Effect.gen(function* exactMethods() {
    const { handle } = yield* mount();

    const client = {
      address: Option.none<string>(),
      addressTrust: "trusted" as const,
      forwarded: [],
    };

    const misses = [
      ["HEAD", "/.env"],
      ["POST", "/.env"],
      ["GET", "/v1/sys/unseal"],
      ["DELETE", "/terraform.tfstate"],
      ["GET", "/.env/"],
      ["GET", "/.ENV"],
      ["GET", "//.env"],
    ] as const;

    for (const [method, path] of misses) {
      const request = new Request(`https://host.example.invalid${path}`, {
        method,
      });

      expect(
        Option.isNone(yield* handle(request, client)),
        `${method} ${path}`
      ).toBe(true);
    }
  }).pipe(freshPorts())
);
