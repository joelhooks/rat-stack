import { expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Redacted } from "effect";

import { decoyPaths } from "../src/decoys.ts";
import { fakePorts } from "../src/fake.ts";
import { CanaryHmacKey } from "../src/key.ts";
import {
  askAndSettle,
  freshPorts,
  hostRequest,
  listeningDecoys,
  mount,
  post,
} from "./fixtures/host.ts";

const recordingProvider = (values: Readonly<Record<string, string>>) => {
  const reads: string[] = [];

  const provider = ConfigProvider.make((path) =>
    Effect.sync(() => {
      const name = path.join(".");
      reads.push(name);

      return values[name] === undefined
        ? undefined
        : ConfigProvider.makeValue(values[name]);
    })
  );

  return { provider, reads };
};

const servedBodies = Effect.gen(function* servedBodies() {
  const tarpit = yield* mount({ decoys: decoyPaths });
  const bodies: string[] = [];

  for (const [method, path] of listeningDecoys) {
    bodies.push(
      (yield* askAndSettle(tarpit, hostRequest(path, { method }))).body
    );
  }

  for (const method of ["initialize", "tools/list", "tools/call", "other"]) {
    const { body } = yield* askAndSettle(
      tarpit,
      post("/mcp", JSON.stringify({ id: 1, jsonrpc: "2.0", method }))
    );

    bodies.push(body);
  }

  return bodies;
});

it.effect("the tarpit reads one setting: its HMAC key", () =>
  Effect.gen(function* oneSetting() {
    const { provider, reads } = recordingProvider({
      TARPIT_HMAC_KEY: "0f".repeat(32),
    });

    const bodies = yield* servedBodies.pipe(
      Effect.provide(Layer.merge(fakePorts(), CanaryHmacKey.config)),
      Effect.provideService(ConfigProvider.ConfigProvider, provider)
    );

    expect(bodies).toHaveLength(16);
    expect(new Set(reads)).toEqual(new Set(["TARPIT_HMAC_KEY"]));
  })
);

const keyFailure = (values: Readonly<Record<string, string>>) =>
  Effect.scoped(Layer.build(CanaryHmacKey.config)).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      recordingProvider(values).provider
    ),
    Effect.flip,
    Effect.map((error) => ("reason" in error ? error.reason : error._tag))
  );

it.effect(
  "there is no default key, and a short or malformed key is refused",
  () =>
    Effect.gen(function* noDefaultKey() {
      expect(yield* keyFailure({})).toBe("ConfigError");
      expect(yield* keyFailure({ TARPIT_HMAC_KEY: "0f".repeat(31) })).toBe(
        "too-short"
      );
      expect(yield* keyFailure({ TARPIT_HMAC_KEY: "relay" })).toBe("not-hex");

      const refused = yield* Effect.scoped(
        Layer.build(CanaryHmacKey.fromHex(Redacted.make("0f".repeat(31))))
      ).pipe(Effect.flip);

      expect(refused.message).not.toContain("0f0f");
    })
);

it.effect("decoys name only example.invalid hosts and no real owner", () =>
  Effect.gen(function* syntheticHosts() {
    const text = (yield* servedBodies).join("\n");

    const hosts = [
      ...text.matchAll(/(?:https?:\/\/|@)(?:[^\s/@"]+@)?(?<host>[\w.-]+)/gu),
    ].map((match) => match.groups?.host ?? "");

    expect(hosts.length).toBeGreaterThan(5);
    expect(hosts.filter((host) => !host.endsWith("example.invalid"))).toEqual(
      []
    );
    expect(text).not.toMatch(
      /joel|hooks|rat-?stack|shitrat|egghead|badass|github|vercel|cloudflare|amazonaws/iu
    );
    expect(text).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/u);
  }).pipe(freshPorts())
);
