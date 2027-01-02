import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { capturedQuery, maskedPath, referrerOf } from "../src/index.js";
import { queryPairs, word } from "./arbitraries.js";

const listedKeys = [
  "ref",
  "utm_campaign",
  "utm_content",
  "utm_medium",
  "utm_source",
  "utm_term",
];

const campaignKey = Arbitrary.schema(
  Schema.Literals([...listedKeys, "email", "token", "t", "q", "UTM_SOURCE"])
);

const readable = [
  "lore",
  "effect-basics",
  "2026",
  "v1.2.3456",
  "main.1234.css",
  "index-3f9c0a6e1b2d4c5e.js",
  "how-to-use-effect",
  "42",
] as const;

const privateSegments = [
  "ada@example.test",
  "ada%40example.test",
  "40213",
  "0199a3b2-6f1e-7c3d-8a4b-1c2d3e4f5a6b",
  "3f9c0a6e1b2d4c5e8f7a",
  "dGhpc0lzQVRva2VuMTIz",
  "ada%40example.test%ZZ",
  "%E0%A4%A%61da%40example.test",
  "40213.pdf",
  "0199a3b2-6f1e-7c3d-8a4b-1c2d3e4f5a6b.json",
] as const;

const maskOf = (secret: string) => {
  if (secret.includes("example.test")) {
    return ":email";
  }

  return `:id${/\.(?:json|pdf)$/u.exec(secret)?.[0] ?? ""}`;
};

describe("request facts", () => {
  it.prop(
    "only the listed query keys are kept, with their values in order",
    { pairs: Arbitrary.array(Arbitrary.all([campaignKey, word])) },
    ({ pairs }) => {
      const params = new URLSearchParams(pairs);

      expect(capturedQuery(params)).toStrictEqual(
        Object.fromEntries(
          [...new Set(pairs.map(([key]) => key))].flatMap((key) =>
            listedKeys.includes(key)
              ? [[key, params.getAll(key).slice(0, 10)]]
              : []
          )
        )
      );
    }
  );

  it.prop(
    "an email never reaches an event, even under a listed key",
    {
      broken: Arbitrary.schema(Schema.Boolean),
      encoded: Arbitrary.schema(Schema.Boolean),
      key: campaignKey,
      name: word,
      pairs: queryPairs,
    },
    ({ broken, encoded, key, name, pairs }) => {
      const email = `${name}@example.test`;

      const captured = capturedQuery(
        new URLSearchParams([
          ...pairs,
          [
            key,
            `list-${encoded ? encodeURIComponent(email) : email}${broken ? "%ZZ" : ""}`,
          ],
        ])
      );

      expect(JSON.stringify(captured)).not.toContain("example.test");
    }
  );

  it.prop(
    "a private path segment is masked and its neighbours are not",
    {
      after: Arbitrary.schema(Schema.Literals(readable)),
      before: Arbitrary.schema(Schema.Literals(readable)),
      secret: Arbitrary.schema(Schema.Literals(privateSegments)),
    },
    ({ after, before, secret }) => {
      const mask = maskOf(secret);

      expect(maskedPath(`/${before}/${secret}/${after}`)).toBe(
        `/${before}/${mask}/${after}`
      );
      expect(referrerOf(`https://example.org/${before}/${secret}`)).toBe(
        `https://example.org/${before}/${mask}`
      );
    }
  );

  it.prop(
    "referrers never carry a query string or fragment",
    {
      fragment: word,
      path: Arbitrary.schema(Schema.Literals(readable)),
      query: word,
      secure: Arbitrary.schema(Schema.Boolean),
    },
    ({ fragment, path, query, secure }) => {
      const origin = `${secure ? "https" : "http"}://example.test`;

      expect(referrerOf(`${origin}/${path}?q=${query}#${fragment}`)).toBe(
        `${origin}/${path}`
      );
      expect(referrerOf(path)).toBeUndefined();
    }
  );
});
