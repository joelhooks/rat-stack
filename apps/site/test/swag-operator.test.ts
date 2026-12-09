import { expect, it } from "@effect/vitest";
import { WallEntry } from "@rat-stack/swag/Shelf/Qualification";
import type { QueueEntry } from "@rat-stack/swag/Shelf/SwagQueue.query";
import { Country, RequestId } from "@rat-stack/swag/Shelf/SwagValues";
import { Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import {
  NotOnTheWall,
  excerptHelper,
  untrusted,
  wallEntryOf,
} from "../scripts/swag-operator-sheets.ts";

const Identifier = Schema.Literals([
  "chargeAcmeCard",
  "acme_order_id",
  "AcmeBilling",
  "retryCount",
  "$customer",
  "_internal",
]);

const Planted = Schema.Literals([
  '"acme-order-secret-value"',
  "'acme-prod.internal'",
  "`https://acme.example/order/42`",
  "https://billing.acme.example/v1/charge",
  "jane.doe@acme.example",
  "10.42.7.19",
]);

const Keyword = Schema.Literals([
  "const",
  "await",
  "try",
  "catch",
  "return",
  "if",
  "=",
  "(",
  ")",
  "{}",
  ";",
]);

const Token = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("identifier"), text: Identifier }),
  Schema.Struct({ kind: Schema.Literal("planted"), text: Planted }),
  Schema.Struct({ kind: Schema.Literal("syntax"), text: Keyword }),
]);

const Snippet = Schema.Array(Token).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(24)
);

it.prop(
  "the excerpt helper blanks every planted string, URL, email and address, and flags exactly the identifiers it leaves, never a keyword or its own blank marks",
  { tokens: Arbitrary.schema(Snippet) },
  ({ tokens }) => {
    const snippet = tokens.map(({ text }) => text).join(" ");
    const { blanked, flagged } = excerptHelper(snippet);

    for (const token of tokens) {
      if (token.kind === "planted") {
        expect(blanked).not.toContain(
          token.text.replaceAll(/^["'`]|["'`]$/gu, "")
        );
      }

      if (token.kind === "identifier") {
        expect(flagged).toContain(token.text);
      }
    }

    expect(flagged).toEqual(
      [
        ...new Set(
          tokens.flatMap((token) =>
            token.kind === "identifier" ? [token.text] : []
          )
        ),
      ].toSorted()
    );
  }
);

const UntrustedText = Schema.String.check(Schema.isMaxLength(200));

const backticky = Arbitrary.schema(UntrustedText).pipe(
  Arbitrary.map((text) => text.replaceAll(/[ab]/gu, "```"))
);

it.prop(
  "untrusted text stays inside its fence, however many backticks it carries",
  { text: backticky },
  ({ text }) => {
    const lines = untrusted("Snippet as sent", text);
    const fence = (lines[2] ?? "").replace(/text$/u, "");
    const body = lines.slice(3, -2);

    expect(fence.length).toBeGreaterThanOrEqual(3);
    expect(body.join("\n")).toBe(text.replace(/\n+$/u, ""));
    expect(body.some((line) => line.trimStart().startsWith(fence))).toBe(false);
    expect(lines.at(-2)).toBe(fence);
  }
);

const queued = (
  overrides: Partial<typeof QueueEntry.Type>
): typeof QueueEntry.Type => ({
  requestId: RequestId.make(`swag_${"1".repeat(32)}`),
  sku: "hat-one-size",
  country: Country.make("US"),
  status: "approved",
  receivedAt: 0,
  expiresAt: 0,
  unitHeld: true,
  contactKept: true,
  duplicateAddressHint: false,
  proofKind: "sin",
  sinCategory: "swallowed-error",
  severity: "felony",
  language: "ts",
  agent: "claude-code",
  adoptionKinds: ["fence"],
  wall: "show",
  published: false,
  ...overrides,
});

const written = {
  excerpt: "try {\n  await thing(order)\n} catch {}\n",
  roast: "An empty catch around money. Bold. Wrong, but bold.",
  badge: true,
  month: "2026-12",
};

it("a wall entry is built only from what a person typed and the facts the Shelf holds", () => {
  const entry = wallEntryOf(queued({}), written);

  expect(Schema.is(WallEntry)(entry)).toBe(true);
  expect(entry).toMatchObject({
    excerpt: "try {\n  await thing(order)\n} catch {}",
    caughtBy: "/lore/errors-are-part-of-the-interface",
    agent: "claude-code",
    badge: true,
  });

  expect(wallEntryOf(queued({ proofKind: "mutant" }), written)).toEqual(
    new NotOnTheWall({ reason: "not-a-sin" })
  );
  expect(wallEntryOf(queued({ wall: "hide" }), written)).toEqual(
    new NotOnTheWall({ reason: "wall-hide" })
  );

  const { severity: _severity, ...unrated } = queued({});

  expect(wallEntryOf(unrated, written)).toEqual(
    new NotOnTheWall({ reason: "unrated" })
  );
});
