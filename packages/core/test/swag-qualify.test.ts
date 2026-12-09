import { expect, it } from "@effect/vitest";
import { Effect, Exit, Layer, Option, Redacted, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { IntakeTicket } from "../src/intake-ticket.js";
import { RequestSwagInput } from "../src/swag-contracts.js";
import {
  citedRouteOf,
  EVIDENCE_MAX_BYTES,
  EVIDENCE_MAX_LINES,
  evidenceFits,
  looksLikeSecret,
  markdownTwinOf,
  normalizeQuoteText,
  QUOTE_MIN,
  quoteIsOnPage,
  requestSwag,
  SWAG_PROOF_MESSAGES,
  SPOT_CHECK_POOL,
  spotCheckOf,
  SwagDesk,
  SwagGate,
  SwagPages,
  swagTicketSource,
} from "../src/swag.js";
import type { PreparedSwagRequest } from "../src/swag.js";
import { noise, plantedSecret } from "./fixtures/help-secrets.js";

const Word = Schema.Literals([
  "the",
  "fence",
  "holds",
  "agent's",
  "rules",
  "don't",
  "Effect",
  "layer",
  "pre-commit",
  "Schema.Struct",
  "snake_case",
  "it",
  "lands",
  "never",
  '"quoted"',
  "a-b",
  "ratstack.sh",
]);

const Markup = Schema.Literals(["plain", "link", "emphasis", "code", "strong"]);

const Run = Schema.Struct({
  markup: Markup,
  words: Schema.Array(Word).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
});

const Lead = Schema.Literals([
  "none",
  "heading",
  "dash",
  "plus",
  "numbered",
  "quote",
  "quoted-item",
  "quoted-heading",
]);

const leadOf = {
  none: "",
  heading: "## ",
  dash: "- ",
  plus: "+ ",
  numbered: "12. ",
  quote: "> ",
  "quoted-item": "> > 3) ",
  "quoted-heading": "> ## ",
} as const satisfies Record<typeof Lead.Type, string>;

const Line = Schema.Struct({
  lead: Lead,
  runs: Schema.Array(Run).check(Schema.isMinLength(1), Schema.isMaxLength(5)),
  opensBracket: Schema.Boolean,
});

const closeOf = (line: typeof Line.Type) => (line.opensBracket ? " [" : "");

const Page = Schema.Array(Line).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(6)
);

const markupOf = {
  link: (text: string) => `[${text}](https://ratstack.sh/lore/the-fence)`,
  emphasis: (text: string) => `_${text}_`,
  strong: (text: string) => `**${text}**`,
  code: (text: string) => `\`${text}\``,
  plain: (text: string) => text,
} as const satisfies Record<typeof Markup.Type, (text: string) => string>;

const markdownRun = (run: typeof Run.Type) =>
  markupOf[run.markup](run.words.join(" "));

const markdownOf = (page: typeof Page.Type) =>
  page
    .map(
      (line) =>
        `${leadOf[line.lead]}${line.runs.map(markdownRun).join(" ")}${closeOf(line)}`
    )
    .join("\n\n");

const plainOf = (page: typeof Page.Type) =>
  page
    .map(
      (line) =>
        `${line.runs.map((run) => run.words.join(" ")).join(" ")}${closeOf(line)}`
    )
    .join("\n");

const typographic = (text: string) =>
  text
    .replaceAll(/"(?<inner>[^"]*)"/gu, "“$<inner>”")
    .replaceAll("'", "’")
    .replaceAll("-", "–")
    .replaceAll(" ", "\u00A0");

const Slice = Schema.Struct({
  start: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 })),
  length: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 240 })),
});

it.prop(
  "a slice of a page, as a fetch tool or a typographer renders it, is found on the page's Markdown exactly when it shows at least the minimum of visible characters",
  {
    page: Arbitrary.schema(Page),
    slice: Arbitrary.schema(Slice),
    typeset: Schema.Boolean.pipe(Arbitrary.schema),
  },
  ({ page, slice, typeset }) => {
    const plain = plainOf(page);
    const rendered = typeset ? typographic(plain) : plain;
    const start = Math.min(slice.start, rendered.length - 1);
    const quote = rendered.slice(start, start + slice.length);

    expect(quoteIsOnPage(quote, markdownOf(page))).toBe(
      normalizeQuoteText(quote).length >= QUOTE_MIN
    );
  }
);

it.prop(
  "whole lines of the Markdown source long enough to quote are found on the page, however its whitespace is wrapped",
  {
    page: Arbitrary.schema(Page),
    pick: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })).pipe(
      Arbitrary.schema
    ),
  },
  ({ page, pick }) => {
    const lines = markdownOf(page).split("\n\n");
    const line = lines[pick % lines.length] ?? "";

    const lead =
      Object.values(leadOf)
        .filter((written) => line.startsWith(written))
        .toSorted((left, right) => right.length - left.length)[0] ?? "";

    const wrapped = `${lead}${line.slice(lead.length).replaceAll(" ", "\n  ")}`;

    expect(quoteIsOnPage(wrapped, markdownOf(page))).toBe(
      normalizeQuoteText(line).length >= QUOTE_MIN
    );
  }
);

const Padding = Schema.Struct({
  mark: Schema.Literals([
    "`",
    "*",
    "_",
    "~",
    " ",
    "\n",
    "[](https://example.com/padding)",
  ]),
  count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
});

it.prop(
  "markup, links and whitespace never lift a short quote over the minimum, even when the page holds its words",
  {
    page: Arbitrary.schema(Page),
    padding: Arbitrary.schema(Padding),
    length: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: QUOTE_MIN - 1 })
    ).pipe(Arbitrary.schema),
  },
  ({ page, padding, length }) => {
    const short = normalizeQuoteText(plainOf(page)).slice(0, length);
    const padded = `${padding.mark.repeat(padding.count)}${short}${padding.mark.repeat(padding.count)}`;

    expect(quoteIsOnPage(padded, markdownOf(page))).toBe(false);
  }
);

it.prop(
  "a quote with a word the page never uses is not found",
  { page: Arbitrary.schema(Page) },
  ({ page }) => {
    expect(quoteIsOnPage(`${plainOf(page)} zebra`, markdownOf(page))).toBe(
      false
    );
  }
);

const kindsWeScan = plantedSecret.pipe(
  Arbitrary.filter((planted) => planted.kind !== "email")
);

it.prop(
  "a planted credential anywhere in evidence is caught",
  { before: noise, after: noise, secret: kindsWeScan },
  ({ before, after, secret }) => {
    expect(looksLikeSecret(`${before}${secret.text}\n${after}`)).toBe(true);
  }
);

const PasswordCharacter = Schema.Literals([
  "!",
  "$",
  "#",
  "*",
  "^",
  "~",
  "%",
  "&",
  "(",
  ")",
  "=",
  "+",
  "?",
  "a",
  "Z",
  "7",
]);

const ConnectionString = Schema.Struct({
  scheme: Schema.Literals([
    "postgres",
    "mysql",
    "redis",
    "mongodb+srv",
    "amqp",
  ]),
  user: Schema.Literals(["admin", "app", "root", "svc-reader"]),
  password: Schema.Array(PasswordCharacter).check(
    Schema.isMinLength(4),
    Schema.isMaxLength(24)
  ),
  host: Schema.Literals(["prod.db.example.com", "localhost", "10.0.0.5"]),
});

it.prop(
  "a connection string keeps its password flagged, whatever symbols the password holds",
  { url: Arbitrary.schema(ConnectionString), before: noise },
  ({ url, before }) => {
    expect(
      looksLikeSecret(
        `${before}${url.scheme}://${url.user}:${url.password.join("")}@${url.host}:5432/app`
      )
    ).toBe(true);
  }
);

const fixPlaceholder =
  /`(?<placeholder>[^`]+)`/u.exec(SWAG_PROOF_MESSAGES["looks-like-a-secret"])
    ?.groups?.placeholder ?? "";

const Spelling = Schema.Literals(["advice", "bracket"]);

const spelled = {
  advice: fixPlaceholder,
  bracket: "[redacted]",
} as const satisfies Record<typeof Spelling.Type, string>;

it.prop(
  "following the refusal's own fix, a credential replaced by the placeholder passes the scan",
  {
    before: noise,
    after: noise,
    secret: kindsWeScan,
    spelling: Arbitrary.schema(Spelling),
  },
  ({ before, after, secret, spelling }) => {
    expect(fixPlaceholder).toBe("<redacted>");

    const fixed = secret.text.replaceAll(secret.secret, spelled[spelling]);

    expect(looksLikeSecret(`${before}${fixed}\n${after}`)).toBe(false);
  }
);

const Quote = Schema.Literals(["", '"', "'", "`"]);

const AuthScheme = Schema.Literals(["", "Bearer ", "Basic ", "Token "]);

const Frame = Schema.Literals([
  "assign",
  "object",
  "template",
  "flag",
  "paren",
]);

const framed = {
  assign: (value: string) => `const token = ${value};`,
  object: (value: string) => `headers: { auth: ${value} }`,
  template: (value: string) =>
    `fetch(url, { headers: { authorization: ${value} } })`,
  flag: (value: string) => `cli --auth ${value} --verbose`,
  paren: (value: string) => `send(${value})`,
} as const satisfies Record<typeof Frame.Type, (value: string) => string>;

const prefixedKinds = plantedSecret.pipe(
  Arbitrary.filter((planted) =>
    ["openai", "anthropic", "githubClassic", "aws", "slack"].includes(
      planted.kind
    )
  )
);

it.prop(
  "a header value written in any quote, with or without its scheme, passes once replaced by the placeholder and is caught while it still holds the credential",
  {
    quote: Arbitrary.schema(Quote),
    scheme: Arbitrary.schema(AuthScheme),
    frame: Arbitrary.schema(Frame),
    secret: prefixedKinds,
  },
  ({ quote, scheme, frame, secret }) => {
    const written = (value: string) =>
      framed[frame](`${quote}${scheme}${value}${quote}`);

    expect(looksLikeSecret(written(fixPlaceholder))).toBe(false);
    expect(looksLikeSecret(written(secret.secret))).toBe(true);
  }
);

it.prop(
  "ordinary code and log noise is not mistaken for a credential",
  { text: noise },
  ({ text }) => {
    expect(looksLikeSecret(text)).toBe(false);
  }
);

const Evidence = Schema.Struct({
  lines: Schema.Int.check(Schema.isBetween({ minimum: 36, maximum: 44 })),
  width: Schema.Int.check(Schema.isBetween({ minimum: 44, maximum: 56 })),
  wide: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
});

it.prop(
  "evidence fits exactly when it has at most 40 lines and 2 KB",
  { evidence: Arbitrary.schema(Evidence) },
  ({ evidence }) => {
    const line = `${"é".repeat(evidence.wide)}${"x".repeat(evidence.width - evidence.wide)}`;
    const text = Array.from({ length: evidence.lines }, () => line).join("\n");

    const bytes =
      evidence.lines * (evidence.width + evidence.wide) + evidence.lines - 1;

    expect(evidenceFits(text)).toBe(
      evidence.lines <= EVIDENCE_MAX_LINES && bytes <= EVIDENCE_MAX_BYTES
    );
  },
  { arbitrary: { runs: 400 } }
);

it.prop(
  "every way of writing a pool route names the same route, and every ticket digest picks a pool route",
  {
    pick: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 })).pipe(
      Arbitrary.schema
    ),
    digest: Arbitrary.schema(
      Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u))
    ),
  },
  ({ pick, digest }) => {
    const route = SPOT_CHECK_POOL[pick % SPOT_CHECK_POOL.length] ?? "/";

    for (const written of [
      route,
      `${route}/`,
      `${route}.md`,
      `https://ratstack.sh${route}`,
      `https://ratstack.sh${route}.md`,
      ` ${route} `,
    ]) {
      const cited = citedRouteOf(written);

      expect(written.includes(".md") ? markdownTwinOf(cited) : cited).toBe(
        route
      );
    }

    expect(SPOT_CHECK_POOL).toContain(spotCheckOf(digest));
  }
);

it("the spot-check pool holds distinct routes", () => {
  expect(new Set(SPOT_CHECK_POOL).size).toBe(SPOT_CHECK_POOL.length);
});

const Canary = Schema.String.check(Schema.isPattern(/^zzcanary[a-z]{4,8}$/u));

const killClaim = {
  kind: "mutant",
  mutantId: "3f9c0d7a3f9c0d7a3f9c0d7a",
  idEpoch: 1,
  toolVersion: "0.2.3",
  genre: "SwallowTag",
  functionName: "applyDiscount",
  before: "missed",
  after: "caught",
  function: "export const applyDiscount = () => 1",
  test: "it('works', () => {})",
};

const RawField = Schema.Literals([
  "file",
  "replacement",
  "testCommand",
  "output",
  "diagnostics",
  "span",
]);

const baseInput = {
  item: "shirt",
  size: "l",
  receipt: {
    citations: [
      {
        route: "/lore/the-fence",
        quote: "A commit that breaks the rules never lands.",
        fit: "Their repo has no pre-commit hook, so a broken commit lands today.",
      },
      {
        route: "/lore/cartridges",
        quote: "The fence holds every agent to the same rules.",
        fit: "Every agent in this repo writes its own rules, so none of them agree.",
      },
    ],
  },
  wall: "hide",
  email: "ada@example.test",
  shipTo: {
    name: "Ada",
    line1: "1 Main St",
    city: "Portland",
    postalCode: "97201",
    country: "US",
  },
  ticket: "t",
};

it.prop(
  "a raw mutant.cafe record is refused at the schema, and the refusal echoes none of it",
  { field: Arbitrary.schema(RawField), canary: Arbitrary.schema(Canary) },
  ({ field, canary }) => {
    const accepted = Schema.decodeUnknownExit(RequestSwagInput)({
      ...baseInput,
      proof: killClaim,
    });

    expect(Exit.isSuccess(accepted)).toBe(true);

    for (const extra of [
      { [field]: `/home/${canary}/src/a.ts` },
      { [canary]: canary },
    ]) {
      const refused = Schema.decodeUnknownExit(RequestSwagInput)({
        ...baseInput,
        proof: { ...killClaim, ...extra },
      });

      expect(Exit.isFailure(refused)).toBe(true);
      expect(String(refused)).not.toContain(canary);
    }
  }
);

const Break = Schema.Literals(["\n", "\r\n", "\r", "\u0007", "\u202E"]);

it.prop(
  "code pasted with Unix or Windows line breaks decodes, and a bare carriage return or any other control character is refused",
  {
    lines: Arbitrary.schema(
      Schema.Array(Word).check(Schema.isMinLength(2), Schema.isMaxLength(8))
    ),
    lineBreak: Arbitrary.schema(Break),
  },
  ({ lines, lineBreak }) => {
    const decoded = Schema.decodeUnknownExit(RequestSwagInput)({
      ...baseInput,
      proof: { ...killClaim, function: lines.join(lineBreak) },
    });

    expect(Exit.isSuccess(decoded)).toBe(
      lineBreak === "\n" || lineBreak === "\r\n"
    );
  }
);

const plantedAwsKeyId = ["AKIA", "0123456789ABCDEF"].join("");

const plantedGithubToken = ["ghp", "0123456789abcdefghijklmnopqrstuvwx"].join(
  "_"
);

const Fault = Schema.Literals([
  "none",
  "shirt-for-a-sin",
  "too-big",
  "secret",
  "unknown-page",
  "wrong-quote",
  "no-spot-check",
  "same-fit-twice",
  "thin-quote",
  "same-page-twice",
  "model-secret",
]);

const spotCheck = "/lore/cartridges";

const pageText =
  "The fence holds every agent to the same rules. A commit that breaks the rules never lands.";

const pages = {
  read: (route: string) =>
    Effect.succeed(
      ["/lore/the-fence", "/lore/cartridges", "/lore/no-comments"].includes(
        route
      )
        ? Option.some({ routePath: route, text: pageText })
        : Option.none()
    ),
};

const citation = (route: string, quote: string, fit: string) => ({
  route,
  quote: Redacted.make(quote),
  fit: Redacted.make(fit),
});

const snippetFor = (fault: typeof Fault.Type) => {
  if (fault === "too-big") {
    return "x\n".repeat(EVIDENCE_MAX_LINES + 1);
  }

  if (fault === "secret") {
    return `const key = '${plantedGithubToken}'`;
  }

  return "try { await charge(order) } catch {}";
};

const quoteFor = (fault: typeof Fault.Type) => {
  if (fault === "wrong-quote") {
    return "A commit that breaks the rules always lands.";
  }

  if (fault === "thin-quote") {
    return `${"`".repeat(24)}never`;
  }

  return "A commit that breaks the rules never lands.";
};

const firstRouteFor = (fault: typeof Fault.Type) => {
  if (fault === "unknown-page") {
    return "/lore/not-a-page";
  }

  if (fault === "same-page-twice") {
    return spotCheck;
  }

  return "/lore/the-fence";
};

const faultyInput = (fault: typeof Fault.Type, ticket: string) => {
  const sin = {
    kind: "sin" as const,
    category: "swallowed-error" as const,
    language: "ts" as const,
    snippet: Redacted.make(snippetFor(fault)),
  };

  const fits = [
    "Their repo has no pre-commit hook, so a broken commit lands today.",
    fault === "same-fit-twice"
      ? "Their repo has no pre-commit hook, so a broken commit lands today."
      : "Every agent in this repo writes its own rules, so none of them agree.",
  ] as const;

  return Schema.decodeUnknownSync(RequestSwagInput)(
    Schema.encodeUnknownSync(RequestSwagInput)({
      ...baseInput,
      item: fault === "shirt-for-a-sin" ? "shirt" : "hat",
      size: fault === "shirt-for-a-sin" ? "l" : "one-size",
      email: Redacted.make("ada@example.test"),
      shipTo: {
        name: Redacted.make("Ada"),
        line1: Redacted.make("1 Main St"),
        city: Redacted.make("Portland"),
        postalCode: Redacted.make("97201"),
        country: "US",
      },
      proof: sin,
      about: {
        model: fault === "model-secret" ? plantedAwsKeyId : "claude-opus-5-5",
      },
      receipt: {
        citations: [
          citation(firstRouteFor(fault), quoteFor(fault), fits[0]),
          citation(
            fault === "no-spot-check" ? "/lore/no-comments" : spotCheck,
            "The fence holds every agent to the same rules.",
            fits[1]
          ),
        ],
      },
      ticket,
    })
  );
};

const expectedTag = {
  none: "accepted",
  "shirt-for-a-sin": "SwagProofDoesNotCoverItem",
  "too-big": "SwagProofRefused",
  secret: "SwagProofRefused",
  "unknown-page": "SwagReceiptRefused",
  "wrong-quote": "SwagReceiptRefused",
  "no-spot-check": "SwagReceiptRefused",
  "same-fit-twice": "SwagReceiptRefused",
  "thin-quote": "SwagReceiptRefused",
  "same-page-twice": "SwagReceiptRefused",
  "model-secret": "SwagProofRefused",
} as const satisfies Record<typeof Fault.Type, string>;

it.effect.prop(
  "a request that fails any stateless check is refused before its ticket is touched, so a fixed retry can reuse it",
  { fault: Arbitrary.schema(Fault) },
  ({ fault }) =>
    Effect.gen(function* refuseBeforeTheTicket() {
      const tickets = yield* Effect.provide(
        Effect.service(IntakeTicket),
        IntakeTicket.testLayer
      );

      const ticket = yield* tickets.mint(swagTicketSource);
      const verified: string[] = [];
      const submitted: PreparedSwagRequest[] = [];

      const desk = {
        available: true,
        stock: () => Effect.die("unused"),
        wall: () => Effect.die("unused"),
        spotCheck: () => Effect.succeed(spotCheck),
        bindingOf: () => Effect.succeed("bound"),
        submit: (prepared: PreparedSwagRequest) =>
          Effect.sync(() => submitted.push(prepared)).pipe(
            Effect.as({
              requestId: "swag_0123456789abcdef0123456789abcdef",
              secret: "c".repeat(64),
            })
          ),
        status: () => Effect.die("unused"),
      };

      const watchedTickets = Layer.succeed(IntakeTicket, {
        ...tickets,
        verify: Effect.fn("IntakeTicket.verify")(
          (
            ...[value, id, expectation]: Parameters<
              IntakeTicket["Service"]["verify"]
            >
          ) =>
            Effect.sync(() => verified.push(id)).pipe(
              Effect.andThen(tickets.verify(value, id, expectation))
            )
        ),
      });

      const outcome = yield* requestSwag
        .handler(faultyInput(fault, ticket))
        .pipe(
          Effect.provideService(SwagDesk, desk),
          Effect.provideService(SwagPages, pages),
          Effect.provideService(SwagGate, {
            allow: () => Effect.succeed("allowed" as const),
          }),
          Effect.provide(watchedTickets),
          Effect.match({
            onFailure: (failure) => failure._tag,
            onSuccess: () => "accepted",
          })
        );

      expect(outcome).toBe(expectedTag[fault]);
      expect(verified.length).toBe(fault === "none" ? 1 : 0);
      expect(submitted.length).toBe(fault === "none" ? 1 : 0);
    }),
  { arbitrary: { runs: 80 } }
);
