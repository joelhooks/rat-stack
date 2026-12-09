import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

import { hasUnsafeReasonCharacter } from "./suggest-contracts.js";
import { SwagAlreadyRequested } from "./swag-already-requested.js";
import { SwagBusy } from "./swag-busy.js";
import { SwagNotShippingThere } from "./swag-not-shipping-there.js";
import { SwagOffline } from "./swag-offline.js";
import { SwagOutOfStock } from "./swag-out-of-stock.js";
import { SwagProofDoesNotCoverItem } from "./swag-proof-does-not-cover-item.js";
import { SwagProofRefused } from "./swag-proof-refused.js";
import {
  ADOPTION_KINDS,
  ADOPTION_KINDS_MAX,
  CITATIONS_MAX,
  CITATIONS_MIN,
  EVIDENCE_OUTER_MAX,
  FIT_MAX,
  FIT_MIN,
  MUTANT_GENRES,
  NOTE_MAX,
  QUOTE_MAX,
  QUOTE_MIN,
  SEVERITIES,
  SIN_CATEGORIES,
  SIN_LANGUAGES,
  SIZE_BANDS,
  STACK_TAGS,
  SWAG_AGENTS,
  WALL_CHOICES,
  WALL_MAX_ENTRIES,
} from "./swag-qualify.js";
import { SwagReceiptRefused } from "./swag-receipt-refused.js";
import { SwagRequestNotFound } from "./swag-request-not-found.js";
import {
  SWAG_TICKET_TTL_MINUTES,
  SwagTicketRefused,
} from "./swag-ticket-refused.js";

export const SWAG_TICKET_SOURCE = "swag";

export const SWAG_REVIEW =
  "Thanks. A person reviews every request. Keep the secret: it is the only way to check on or withdraw this request, and we cannot resend it.";

export const SwagItem = Schema.Literals(["shirt", "hat"]).annotate({
  description: "The item: a t-shirt or a hat.",
});

export const SwagSize = Schema.Literals([
  "s",
  "m",
  "l",
  "xl",
  "2xl",
  "one-size",
]).annotate({
  description: "Shirts come in s, m, l, xl and 2xl; hats in one-size.",
});

export const sizesOf = {
  shirt: ["s", "m", "l", "xl", "2xl"],
  hat: ["one-size"],
} as const satisfies Record<
  typeof SwagItem.Type,
  readonly (typeof SwagSize.Type)[]
>;

const plainText = Schema.makeFilter((value: string) =>
  hasUnsafeReasonCharacter(value)
    ? "Use plain text, without control or text-direction characters."
    : undefined
);

const notBlank = Schema.makeFilter((value: string) =>
  value.trim().length > 0 ? undefined : "This field cannot be blank."
);

const contactText = (maxLength: number, description: string) =>
  Schema.RedactedFromValue(
    Schema.String.annotate({ description }).check(
      Schema.isMaxLength(maxLength),
      notBlank,
      plainText
    )
  );

const oneEmailAddress = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export const SwagEmail = Schema.RedactedFromValue(
  Schema.String.annotate({
    description:
      "The person's email. It is sealed with the address and only used to stop duplicate requests.",
  }).check(
    Schema.isMaxLength(254),
    Schema.makeFilter((value: string) =>
      oneEmailAddress.test(value) ? undefined : "Give one email address."
    )
  )
);

export const SwagCountry = Schema.String.check(
  Schema.isPattern(/^[A-Z]{2}$/u)
).annotate({
  description: "An ISO 3166-1 alpha-2 country code, such as US.",
});

export const SwagShipTo = Schema.Struct({
  name: contactText(100, "The recipient's name."),
  line1: contactText(200, "The first address line."),
  line2: Schema.optionalKey(contactText(200, "A second address line.")),
  city: contactText(100, "The city or town."),
  region: Schema.optionalKey(
    contactText(100, "The state, province or region.")
  ),
  postalCode: contactText(20, "The postal or ZIP code."),
  country: SwagCountry,
  phone: Schema.optionalKey(
    contactText(40, "A phone number for the carrier, if one is needed.")
  ),
}).annotate({
  description:
    "Where to send it. Sealed on arrival, never logged, and deleted when the request closes.",
});

export const SwagTicket = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096)
).annotate({
  description: `A single-use swag ticket from https://ratstack.sh/swag. It covers one request and expires ${SWAG_TICKET_TTL_MINUTES} minutes after it is issued.`,
});

export const SwagRequestId = Schema.String.check(
  Schema.isPattern(/^swag_[0-9a-f]{32}$/u)
).annotate({ description: "The request id from the receipt." });

export const SwagSecret = Schema.RedactedFromValue(
  Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)).annotate({
    description: "The secret from the receipt.",
  })
);

export const SwagStatus = Schema.Literals([
  "pending",
  "approved",
  "shipped",
  "declined",
  "expired",
  "withdrawn",
  "cancelled",
]);

export const SwagStockOutput = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ item: SwagItem, size: SwagSize, left: Schema.Int })
  ),
  shipsTo: Schema.Array(Schema.String),
});

const codeText = Schema.makeFilter((value: string) =>
  hasUnsafeReasonCharacter(value.replaceAll("\r\n", "\n"))
    ? "Use plain text with \\n or \\r\\n line breaks, without other control or text-direction characters."
    : undefined
);

const evidenceText = (description: string) =>
  Schema.RedactedFromValue(
    Schema.String.annotate({ description }).check(
      Schema.isMaxLength(EVIDENCE_OUTER_MAX),
      notBlank,
      codeText
    )
  );

const noteText = (minLength: number, maxLength: number, description: string) =>
  Schema.RedactedFromValue(
    Schema.String.annotate({ description }).check(
      Schema.isMinLength(minLength),
      Schema.isMaxLength(maxLength),
      notBlank,
      plainText
    )
  );

const closedStruct = <Fields extends Schema.Struct.Fields>(
  fields: Fields,
  refusal: string
) => {
  const allowed: ReadonlySet<string> = new Set(Object.keys(fields));

  return Schema.StructWithRest(Schema.Struct(fields), [
    // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- the rest record only lets the key filter see unexpected keys; any value there is refused, never read
    Schema.Record(Schema.String, Schema.Unknown),
  ]).check(
    Schema.makeFilter((value) =>
      Object.keys(value).every((key) => allowed.has(key)) ? undefined : refusal
    )
  );
};

export const SwagSinCategory = Schema.Literals(SIN_CATEGORIES).annotate({
  description:
    "The kind of sin, each caught by a rat-stack rule or page listed on https://ratstack.sh/swag.",
});

export const SwagSinLanguage = Schema.Literals(SIN_LANGUAGES).annotate({
  description: "The snippet's language.",
});

export const SwagMutantGenre = Schema.Literals(MUTANT_GENRES).annotate({
  description: "The mutant.cafe genre of the killed mutant.",
});

export const SwagAdoptionKind = Schema.Literals(ADOPTION_KINDS).annotate({
  description:
    "A piece of rat-stack the human's codebase already uses. Self-declared; it sorts the queue and nothing else.",
});

export const SwagAgent = Schema.Literals(SWAG_AGENTS).annotate({
  description: "The agent product sending the request.",
});

export const SwagStackTag = Schema.Literals(STACK_TAGS);

export const SwagSizeBand = Schema.Literals(SIZE_BANDS).annotate({
  description: "Roughly how many lines of code the codebase holds.",
});

export const SwagWallChoice = Schema.Literals(WALL_CHOICES).annotate({
  description:
    "`show` lets a person write an anonymized entry about this sin on https://ratstack.sh/swag/wall; `hide` keeps it off. Required, with no default.",
});

export const SwagSeverity = Schema.Literals(SEVERITIES);

export const SwagSinProof = closedStruct(
  {
    kind: Schema.Literal("sin"),
    category: SwagSinCategory,
    language: SwagSinLanguage,
    snippet: evidenceText(
      "The sinful code, at most 40 lines and 2 KB. Sealed on arrival; a person reads it and it is never published as sent."
    ),
    confession: Schema.optionalKey(
      noteText(
        1,
        NOTE_MAX,
        "One line on what the sin does. Sealed; never published."
      )
    ),
  },
  "Send only the sin fields: kind, category, language, snippet and confession."
).annotate({ description: "Confess one sin from the human's code (hat)." });

export const SwagMutantProof = closedStruct(
  {
    kind: Schema.Literal("mutant"),
    mutantId: Schema.String.check(Schema.isPattern(/^[0-9a-f]{24}$/u)).annotate(
      {
        description:
          "The 24-hex mutant id from mutants.out/missed.txt, saved before the rerun.",
      }
    ),
    idEpoch: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 1000 })
    ).annotate({ description: "mutant.cafe's mutant id epoch." }),
    toolVersion: Schema.String.check(
      Schema.isMaxLength(20),
      Schema.isPattern(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/u)
    ).annotate({ description: "The mutant.cafe version, such as 0.2.3." }),
    genre: SwagMutantGenre,
    functionName: Schema.String.check(
      Schema.isMaxLength(64),
      Schema.isPattern(/^[A-Za-z_$][A-Za-z0-9_$]*$/u)
    ).annotate({ description: "The mutated function's name." }),
    before: Schema.Literal("missed"),
    after: Schema.Literal("caught"),
    function: evidenceText(
      "The mutated function, at most 40 lines and 2 KB. Sealed on arrival."
    ),
    test: evidenceText(
      "The test that now kills the mutant, at most 40 lines and 2 KB. Sealed on arrival."
    ),
  },
  "Send only the kill claim fields: kind, mutantId, idEpoch, toolVersion, genre, functionName, before, after, function and test. A raw mutant.cafe record is refused."
).annotate({
  description:
    "Claim one mutant.cafe mutant you killed in the human's code (shirt). We can't rerun it; a person reads the function and the test.",
});

export const SwagProof = Schema.Union([SwagSinProof, SwagMutantProof]).annotate(
  {
    description:
      'One confessed sin (`kind: "sin"`, earns a hat) or one killed mutant (`kind: "mutant"`, earns a shirt or a hat). Unknown keys are refused.',
  }
);

export const SwagCitation = Schema.Struct({
  route: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(300),
    plainText
  ).annotate({
    description:
      "The page's route or URL on ratstack.sh, such as /lore/the-fence.",
  }),
  quote: noteText(
    QUOTE_MIN,
    QUOTE_MAX,
    "One sentence copied word for word from that page."
  ),
  fit: noteText(
    FIT_MIN,
    FIT_MAX,
    "How that page fits the codebase you're in. A person reads every one."
  ),
});

export const SwagReceiptProof = Schema.Struct({
  citations: Schema.Array(SwagCitation)
    .check(Schema.isMinLength(CITATIONS_MIN), Schema.isMaxLength(CITATIONS_MAX))
    .annotate({
      description: `${CITATIONS_MIN} to ${CITATIONS_MAX} citations, each a route, a quote and a fit note.`,
    }),
}).annotate({
  description:
    "2 to 5 quotes from rat-stack pages, each with a fit note. One must cite the spot-check page your ticket picked.",
});

export const SwagAbout = Schema.Struct({
  agent: Schema.optionalKey(SwagAgent),
  model: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9.-]{1,40}$/u)).annotate({
      description: "The model's slug, such as claude-opus-5-5. Joel-only.",
    })
  ),
  stack: Schema.optionalKey(
    Schema.Array(SwagStackTag)
      .check(Schema.isMaxLength(STACK_TAGS.length))
      .annotate({ description: "What the codebase is built with." })
  ),
  sizeBand: Schema.optionalKey(SwagSizeBand),
}).annotate({
  description:
    "Optional, counted in buckets for Joel: which agent, model and stack. Never published except the agent's product name.",
});

export const SwagAdoption = Schema.Struct({
  kinds: Schema.Array(SwagAdoptionKind)
    .check(Schema.isMaxLength(ADOPTION_KINDS_MAX))
    .annotate({
      description:
        "The rat-stack pieces the codebase already uses. Self-declared: they sort the queue and can earn a wall badge, nothing more.",
    }),
  note: Schema.optionalKey(
    noteText(1, NOTE_MAX, "How the codebase uses them. Sealed.")
  ),
}).annotate({
  description:
    "Optional bonus: what of rat-stack the codebase already uses. Nothing is unlocked by it.",
});

export const RequestSwagInput = Schema.Struct({
  item: SwagItem,
  size: SwagSize,
  proof: SwagProof,
  receipt: SwagReceiptProof,
  about: Schema.optionalKey(SwagAbout),
  adoption: Schema.optionalKey(SwagAdoption),
  wall: SwagWallChoice,
  email: SwagEmail,
  shipTo: SwagShipTo,
  ticket: SwagTicket,
}).check(
  Schema.makeFilter((input) =>
    sizesOf[input.item].some((size) => size === input.size)
      ? undefined
      : "Shirts come in s, m, l, xl and 2xl; hats only in one-size."
  )
);

export const SwagReceipt = Schema.Struct({
  requestId: Schema.String,
  secret: Schema.String,
  status: Schema.Literal("pending"),
  wall: SwagWallChoice,
  message: Schema.Literal(SWAG_REVIEW),
});

export const SwagRequestInput = Schema.Struct({
  requestId: SwagRequestId,
  secret: SwagSecret,
  withdraw: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Set to true to withdraw the request and delete its address at once.",
    })
  ),
  hideFromWall: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Set to true to take this request's entry off the wall at once, and keep it off. withdraw wins when both are set.",
    })
  ),
});

export const SwagRequestOutput = Schema.Struct({
  requestId: Schema.String,
  item: SwagItem,
  size: SwagSize,
  status: SwagStatus,
  addressKept: Schema.Boolean,
  wallShown: Schema.Boolean,
});

export const SwagWallEntry = Schema.Struct({
  severity: SwagSeverity,
  category: SwagSinCategory,
  language: SwagSinLanguage,
  month: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}$/u)),
  agent: Schema.optionalKey(Schema.String),
  badge: Schema.Boolean,
  excerpt: Schema.String,
  roast: Schema.String,
  caughtBy: Schema.String,
});

export const SwagWallOutput = Schema.Struct({
  entries: Schema.Array(SwagWallEntry).check(
    Schema.isMaxLength(WALL_MAX_ENTRIES)
  ),
  mutantsKilled: Schema.Struct({
    total: Schema.Int,
    byGenre: Schema.Array(
      Schema.Struct({ genre: SwagMutantGenre, count: Schema.Int })
    ),
  }),
});

export const swagStockContract = defineContract("swagStock", {
  guide: { example: {} },
  annotations: { openWorld: true, readOnly: true, title: "Swag stock" },
  description:
    "Swag left by item and size, and where it ships. Read https://ratstack.sh/swag before asking for anything.",
  failure: SwagOffline,
  input: Schema.Struct({}),
  output: SwagStockOutput,
});

export const swagWallContract = defineContract("swagWall", {
  guide: { example: {} },
  annotations: { openWorld: true, readOnly: true, title: "Swag wall" },
  description: `The wall of shame: up to ${WALL_MAX_ENTRIES} anonymized sins that agents snitched and a person wrote up, newest first, plus this drop's killed mutants by genre.`,
  failure: SwagOffline,
  input: Schema.Struct({}),
  output: SwagWallOutput,
});

export const requestSwagContract = defineContract("requestSwag", {
  guide: {
    example: {
      item: "hat",
      size: "one-size",
      proof: {
        kind: "sin",
        category: "swallowed-error",
        language: "ts",
        snippet: "try {\n  await charge(order)\n} catch {}\n",
        confession: "Payments fail silently until the bank calls.",
      },
      receipt: {
        citations: [
          {
            route: "/lore/the-fence",
            quote: "<one sentence copied word for word>",
            fit: "They have no lint gate on empty catches; this would have failed the commit.",
          },
          {
            route: "<the spot-check page named on /swag>",
            quote: "<one sentence copied word for word>",
            fit: "<how that page fits this codebase, in 40 to 400 characters>",
          },
        ],
      },
      about: { agent: "claude-code", stack: ["node", "effect"] },
      adoption: { kinds: ["effect-service"] },
      wall: "show",
      email: "ada@example.com",
      shipTo: {
        name: "Ada",
        line1: "1 Main St",
        city: "Portland",
        postalCode: "97201",
        country: "US",
      },
      ticket: "<ticket>",
    },
  },
  annotations: { openWorld: true, readOnly: false, title: "Request swag" },
  description:
    "Ask for one shirt or hat for one person, with receipts: quotes from rat-stack pages and how they fit the codebase, plus one confessed sin (hat) or one killed mutant.cafe mutant (shirt). Read https://ratstack.sh/swag first; it holds the single-use ticket, the spot-check page and the rules. Nothing is reserved: a person approves each request, and approval spends the stock. The address and evidence are sealed on arrival and deleted when the request closes. The receipt holds a request id and a secret; keep both.",
  failure: Schema.Union([
    SwagOffline,
    SwagBusy,
    SwagTicketRefused,
    SwagOutOfStock,
    SwagNotShippingThere,
    SwagAlreadyRequested,
    SwagReceiptRefused,
    SwagProofRefused,
    SwagProofDoesNotCoverItem,
  ]),
  input: RequestSwagInput,
  output: SwagReceipt,
});

export const swagRequestContract = defineContract("swagRequest", {
  guide: {
    example: {
      requestId: "swag_0123456789abcdef0123456789abcdef",
      secret:
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    },
  },
  annotations: {
    openWorld: true,
    readOnly: false,
    title: "Check or withdraw a swag request",
  },
  description:
    "Check a swag request by id and secret. With withdraw set to true, withdraw it and delete its address, evidence and wall entry at once; a shipped request stays shipped and only those go. With hideFromWall set to true, take its wall entry down at once and keep it down.",
  failure: Schema.Union([SwagOffline, SwagBusy, SwagRequestNotFound]),
  input: SwagRequestInput,
  output: SwagRequestOutput,
});

export const swagContracts = [
  swagStockContract,
  swagWallContract,
  requestSwagContract,
  swagRequestContract,
] as const;

export type RequestSwagInputType = typeof RequestSwagInput.Type;

export type SwagRequestOutputType = typeof SwagRequestOutput.Type;

export type SwagStockOutputType = typeof SwagStockOutput.Type;

export type SwagWallOutputType = typeof SwagWallOutput.Type;
