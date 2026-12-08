import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Ref, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { SUGGESTION_SOURCE_MAX_LENGTH } from "../src/suggest-contracts.js";
import {
  hostClass,
  isPublicHttpsUrl,
  judgeHop,
  SOURCE_PROBE_MAX_REDIRECTS,
  suggestionItem,
  walkRedirects,
} from "../src/suggest.js";
import type { HopResponse, HostClass } from "../src/suggest.js";

const Label = Schema.String.check(Schema.isPattern(/^q[a-z0-9]{0,8}$/u));

const Octet = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));

const Family = Schema.Union([
  Schema.Struct({
    family: Schema.Literal("public"),
    tld: Schema.Literals(["com", "dev", "io", "sh", "org", "co.uk"]),
  }),
  Schema.Struct({
    family: Schema.Literal("loopback"),
    tld: Schema.Literal("localhost"),
  }),
  Schema.Struct({
    family: Schema.Literal("special-use"),
    tld: Schema.Literals([
      "local",
      "internal",
      "lan",
      "home",
      "home.arpa",
      "in-addr.arpa",
      "test",
      "invalid",
      "example",
      "onion",
      "corp",
    ]),
  }),
  Schema.Struct({
    family: Schema.Literal("tailnet"),
    tld: Schema.Literals(["ts.net", "example-tailnet.ts.net"]),
  }),
  Schema.Struct({
    family: Schema.Literal("self"),
    tld: Schema.Literal("ratstack.sh"),
  }),
  Schema.Struct({
    family: Schema.Literal("ip-literal"),
    octets: Schema.Tuple([Octet, Octet, Octet, Octet]),
  }),
  Schema.Struct({
    family: Schema.Literal("ipv6"),
    group: Schema.Literals(["::1", "fd00::1", "fe80::1", "2606:4700::1"]),
  }),
]);

const Host = Schema.Struct({
  family: Family,
  labels: Schema.Array(Label).check(Schema.isMaxLength(3)),
  trailingDots: Schema.Literals([0, 1, 2]),
  shout: Schema.Boolean,
});

const spell = (host: typeof Host.Type) => {
  const { family } = host;

  if (family.family === "ip-literal") {
    return family.octets.join(".");
  }

  if (family.family === "ipv6") {
    return `[${family.group}]`;
  }

  const name = [...host.labels, family.tld].join(".");
  const dotted = `${name}${".".repeat(host.trailingDots)}`;

  return host.shout ? dotted.toUpperCase() : dotted;
};

const expectedClass = (host: typeof Host.Type): HostClass => {
  const { family } = host;

  if (family.family === "ipv6") {
    return "ip-literal";
  }

  if (family.family === "public" && host.labels.length === 0) {
    return family.tld === "co.uk" ? "public" : "single-label";
  }

  return family.family;
};

const parsedHostname = (host: string) => new URL(`https://${host}/x`).hostname;

describe("source host classes", () => {
  it.prop(
    "only public hostnames pass, whatever the case, trailing dots or private suffix",
    { host: Arbitrary.schema(Host) },
    ({ host }) => {
      const spelled = spell(host);
      const expected = expectedClass(host);

      expect(hostClass(parsedHostname(spelled))).toBe(expected);
      expect(isPublicHttpsUrl(`https://${spelled}/x`)).toBe(
        expected === "public"
      );
    }
  );

  it.prop(
    "a public host never passes with another scheme, a port or credentials",
    {
      label: Arbitrary.schema(Label),
      port: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }))
      ),
      scheme: Arbitrary.schema(Schema.Literals(["http", "ftp", "ws", "wss"])),
    },
    ({ label, port, scheme }) => {
      const host = `${label}.example-site.com`;

      expect(isPublicHttpsUrl(`https://${host}/`)).toBe(true);
      expect(isPublicHttpsUrl(`${scheme}://${host}/`)).toBe(false);
      expect(isPublicHttpsUrl(`https://user:pw@${host}/`)).toBe(false);
      expect(isPublicHttpsUrl(`https://${host}:${port}/`)).toBe(port === 443);
    }
  );

  it.prop(
    "a trailing dot or capitals never make a second item for the same page",
    {
      label: Arbitrary.schema(Label),
      dots: Arbitrary.schema(Schema.Literals([1, 2])),
    },
    ({ label, dots }) => {
      const plain = `https://${label}.example-site.com/page`;
      const spelled = `https://${label.toUpperCase()}.EXAMPLE-SITE.COM${".".repeat(dots)}/page`;

      expect(suggestionItem("news", { sources: [spelled] }).item).toBe(plain);
    }
  );
});

const Target = Schema.Literals([
  "public",
  "relative",
  "http",
  "loopback",
  "metadata",
  "tailnet",
  "self",
  "ported",
  "missing-location",
]);

const Hop = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("redirect"),
    status: Schema.Literals([301, 302, 303, 307, 308]),
    target: Target,
  }),
  Schema.Struct({
    kind: Schema.Literal("answer"),
    status: Schema.Literals([
      200, 204, 206, 304, 401, 403, 404, 410, 429, 500, 503,
    ]),
  }),
]);

const Chain = Schema.Array(Hop).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(7)
);

const locations: Record<
  Exclude<typeof Target.Type, "missing-location">,
  (next: number) => string
> = {
  http: (next) => `http://hop${next}.example-site.com/p`,
  loopback: () => "https://localhost./admin",
  metadata: () => "http://169.254.169.254/latest/meta-data",
  ported: (next) => `https://hop${next}.example-site.com:8443/p`,
  public: (next) => `https://hop${next}.example-site.com/p`,
  relative: (next) => `/p${next}`,
  self: () => "https://ratstack.sh/llms-full.txt",
  tailnet: () => "https://box.example-tailnet.ts.net/",
};

const locationFor = (target: typeof Target.Type, next: number) =>
  target === "missing-location" ? undefined : locations[target](next);

const allowedTargets: ReadonlySet<typeof Target.Type> = new Set([
  "public",
  "relative",
]);

const resolvingStatuses: ReadonlySet<number> = new Set([
  200, 204, 206, 304, 401, 403, 429,
]);

const modelVerdict = (chain: readonly (typeof Hop.Type)[]) => {
  for (const [index, hop] of chain.entries()) {
    if (hop.kind === "answer") {
      return resolvingStatuses.has(hop.status);
    }

    if (
      !allowedTargets.has(hop.target) ||
      index >= SOURCE_PROBE_MAX_REDIRECTS
    ) {
      return false;
    }
  }

  return true;
};

describe("source redirect walk", () => {
  it("refuses a redirect target longer than a stored source may be", () => {
    const start = "https://start.example-site.com/p";
    const base = "https://hop.example-site.com/";
    const fits = `${base}${"a".repeat(SUGGESTION_SOURCE_MAX_LENGTH - base.length)}`;

    expect(judgeHop(start, { location: fits, status: 301 })).toEqual({
      kind: "redirect",
      url: fits,
    });
    expect(judgeHop(start, { location: `${fits}a`, status: 301 })).toEqual({
      kind: "refused",
    });
  });

  it.effect.prop(
    "follows at most three public https hops and never requests anything else",
    { chain: Arbitrary.schema(Chain) },
    ({ chain }) =>
      Effect.gen(function* walk() {
        const requested = yield* Ref.make<readonly string[]>([]);

        const hop = (url: string) =>
          Effect.gen(function* answer() {
            const seen = yield* Ref.updateAndGet(requested, (all) => [
              ...all,
              url,
            ]);

            const step = chain[seen.length - 1];

            if (step === undefined) {
              return { location: undefined, status: 200 } satisfies HopResponse;
            }

            return step.kind === "answer"
              ? ({
                  location: undefined,
                  status: step.status,
                } satisfies HopResponse)
              : ({
                  location: locationFor(step.target, seen.length),
                  status: step.status,
                } satisfies HopResponse);
          });

        const landed = yield* walkRedirects(
          "https://start.example-site.com/p",
          hop
        );

        const urls = yield* Ref.get(requested);

        expect(landed).toEqual(
          modelVerdict(chain)
            ? Option.fromUndefinedOr(urls.at(-1))
            : Option.none()
        );
        expect(urls.length).toBeLessThanOrEqual(SOURCE_PROBE_MAX_REDIRECTS + 1);
        expect(urls.every(isPublicHttpsUrl)).toBe(true);
      })
  );

  it.effect.prop(
    "a chain of public redirects resolves only within the hop limit",
    {
      depth: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8 }))
      ),
      relative: Arbitrary.schema(Schema.Boolean),
    },
    ({ depth, relative }) =>
      Effect.gen(function* deepChain() {
        const requested = yield* Ref.make<readonly string[]>([]);

        const hop = (url: string) =>
          Ref.updateAndGet(requested, (all) => [...all, url]).pipe(
            Effect.map((all): HopResponse =>
              all.length > depth
                ? { location: undefined, status: 200 }
                : {
                    location: relative
                      ? `/step-${all.length}`
                      : `https://hop${all.length}.example-site.com/p`,
                    status: 302,
                  }
            )
          );

        const landed = yield* walkRedirects(
          "https://start.example-site.com/p",
          hop
        );

        const urls = yield* Ref.get(requested);

        const last = relative
          ? `https://start.example-site.com/step-${depth}`
          : `https://hop${depth}.example-site.com/p`;

        expect(landed).toEqual(
          depth > SOURCE_PROBE_MAX_REDIRECTS
            ? Option.none()
            : Option.some(
                depth === 0 ? "https://start.example-site.com/p" : last
              )
        );
        expect(urls).toHaveLength(
          Math.min(depth, SOURCE_PROBE_MAX_REDIRECTS) + 1
        );
      })
  );
});
