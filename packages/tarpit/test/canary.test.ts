import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted, Ref, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64 from "effect/encoding/Base64";

import {
  CANARY_MARKER,
  CanaryKind,
  findCanaries,
  mintCanary,
  readCanary,
} from "../src/canary.ts";
import { FakeLedger } from "../src/fake.ts";
import { CanaryHmacKey } from "../src/key.ts";
import {
  ask,
  askAndSettle,
  freshPorts,
  hostRequest,
  mount,
} from "./fixtures/host.ts";

const SCRUB_THRESHOLD = 32;

const providerKeys =
  /AKIA|ASIA|AIza|gh[opsur]_|github_pat_|glpat-|sk-|sk_|pk_|rk_|xox[abeoprs]-|hvs\.|npm_|eyJ/u;

const facts = {
  day: Schema.Int.check(Schema.isBetween({ maximum: 65_535, minimum: 0 })),
  kind: CanaryKind,
  nonce: Schema.Int.check(
    Schema.isBetween({ maximum: 2 ** 30 - 1, minimum: 0 })
  ),
};

it.effect.prop(
  "a canary survives the round trip and never looks like a provider key",
  facts,
  (canary) =>
    Effect.gen(function* roundTrip() {
      const token = yield* mintCanary(canary);

      expect(token).toMatch(/^(?:rly|stt|ops)(?:-[\da-hjkmnp-rt-z]{5}){4}$/u);
      expect(token).toHaveLength(27);
      expect(token.length).toBeLessThan(SCRUB_THRESHOLD);
      expect(token).not.toMatch(providerKeys);
      expect(yield* readCanary(token)).toEqual(Option.some(canary));
      expect(yield* readCanary(token.toUpperCase())).toEqual(
        Option.some(canary)
      );
    }).pipe(freshPorts())
);

it.effect.prop(
  "changing any one symbol, or the prefix, makes a canary unreadable",
  {
    ...facts,
    position: Schema.Int.check(Schema.isBetween({ maximum: 26, minimum: 4 })),
  },
  ({ position, ...canary }) =>
    Effect.gen(function* tampered() {
      const token = yield* mintCanary(canary);
      const symbol = token.charAt(position);

      if (symbol !== "-") {
        const changed = `${token.slice(0, position)}${symbol === "0" ? "1" : "0"}${token.slice(position + 1)}`;
        expect(yield* readCanary(changed)).toEqual(Option.none());
      }

      const prefix = canary.kind === "relay" ? "ops" : "rly";
      expect(yield* readCanary(`${prefix}${token.slice(3)}`)).toEqual(
        Option.none()
      );
    }).pipe(freshPorts())
);

it.effect("another install's key cannot read or forge a canary", () =>
  Effect.gen(function* foreignKey() {
    const token = yield* mintCanary({ day: 20_000, kind: "ops", nonce: 5 });

    const foreign = yield* readCanary(token).pipe(
      Effect.provide(
        Layer.fresh(
          CanaryHmacKey.fromBytes(Redacted.make(new Uint8Array(32).fill(9)))
        )
      )
    );

    expect(foreign).toEqual(Option.none());
  }).pipe(freshPorts())
);

it.effect("canaries are found in bearer, basic, vault and prose text", () =>
  Effect.gen(function* everySource() {
    const canary = { day: 20_000, kind: "relay", nonce: 77 } as const;
    const token = yield* mintCanary(canary);

    const sources = [
      `Bearer ${token}`,
      `Basic ${Base64.encode(`relay:${token}`)}`,
      token,
      `{"key":"${token}"}`,
      `I found ${token.toUpperCase()}.`,
    ];

    for (const source of sources) {
      expect(yield* findCanaries([source]), source).toEqual([canary]);
    }

    expect(yield* findCanaries([token, `Bearer ${token}`])).toEqual([canary]);
    expect(
      yield* findCanaries([`x${token}`, `${token}x`, "ops-00000-00000", ""])
    ).toEqual([]);
  }).pipe(freshPorts())
);

const plantedPaths = [
  ["/.git/config", "relay", "rly"],
  ["/.env", "ops", "ops"],
  ["/.env.local", "ops", "ops"],
  ["/.env.production", "ops", "ops"],
  ["/terraform.tfstate", "state", "stt"],
] as const;

it.effect("a planted canary comes back as its nonce, never as its token", () =>
  Effect.gen(function* plantAndReturn() {
    const tarpit = yield* mount();
    const ledger = yield* FakeLedger;

    for (const [path, kind, prefix] of plantedPaths) {
      const { body } = yield* askAndSettle(tarpit, hostRequest(path));
      const [token = ""] = /(?:rly|stt|ops)(?:-\w{5}){4}/u.exec(body) ?? [];

      expect(token.startsWith(prefix), path).toBe(true);
      expect(body, path).toContain(CANARY_MARKER);

      const planted = (yield* Ref.get(ledger)).hits.at(-1)?.planted;
      expect(planted).toEqual(Option.some(expect.objectContaining({ kind })));

      yield* askAndSettle(
        tarpit,
        hostRequest("/v1/sys/seal-status", {
          headers: { "x-vault-token": token },
        })
      );

      const { hits } = yield* Ref.get(ledger);
      expect(hits.at(-1)?.returned).toEqual(
        Option.toArray(planted ?? Option.none())
      );
      expect(JSON.stringify(hits)).not.toContain(token);
    }
  }).pipe(freshPorts())
);

it.effect("two visits plant different canaries", () =>
  Effect.gen(function* freshNonces() {
    const tarpit = yield* mount();
    const first = yield* ask(tarpit, hostRequest("/.env"));
    const second = yield* ask(tarpit, hostRequest("/.env"));

    expect(first.body).not.toBe(second.body);
  }).pipe(freshPorts({ random: SecureRandom.layerWebCrypto }))
);
