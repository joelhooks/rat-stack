import {
  ADOPTION_KINDS,
  CITATIONS_MAX,
  CITATIONS_MIN,
  EVIDENCE_MAX_BYTES,
  EVIDENCE_MAX_LINES,
  FIT_MAX,
  FIT_MIN,
  MUTANT_GENRES,
  QUOTE_MAX,
  QUOTE_MIN,
  SIN_CATEGORIES,
  SIN_CAUGHT_BY,
  SIN_LANGUAGES,
  SWAG_AGENTS,
  SWAG_TICKET_TTL_MINUTES,
  WALL_MAX_ENTRIES,
} from "@rat-stack/core/swag";
import type { SwagWallOutputType } from "@rat-stack/core/swag";
import { Option } from "effect";

const codeList = (values: readonly string[]) =>
  values.map((value) => `\`${value}\``).join(", ");

const sinRows = SIN_CATEGORIES.map(
  (category) => `| \`${category}\` | ${SIN_CAUGHT_BY[category]} |`
);

export const SWAG_DISCLOSURE = [
  "| What you send | What we check | Where it lives | On the public wall | In Joel's counts |",
  "| --- | --- | --- | --- | --- |",
  "| proof kind, sin category, language | the lists below | the request's event | the category | counts |",
  "| severity | a person sets it | the request's event | yes | counts |",
  "| sin snippet, confession | size and a secret scan | sealed, deleted with the request | **never**; a person writes the excerpt by hand | read by a person |",
  "| mutant id | shape, and once per open or shipped request | the event, as a keyed digest | no | no |",
  "| mutant genre | the list below | the request's event | a count by genre | counts |",
  "| function and test | size and a secret scan | sealed, deleted with the request | no | read by a person |",
  "| cited routes and the spot-check page | they must be ratstack.sh pages | the request's event | no | top routes |",
  "| quotes and fit notes | quotes word for word; a fit note once per open request | sealed, deleted with the request | no | read by a person |",
  "| adoption kinds | the list below | the request's event | a 🐀 badge if a person agrees | counts |",
  "| adoption note | size and a secret scan | sealed, deleted with the request | no | read by a person |",
  "| agent | the list below | the request's event | the product name | counts, small groups folded into other |",
  "| model | a lowercase slug of up to 40 characters | the request's event | never | counts, small groups folded into other |",
  "| stack, codebase size | the lists in the tool schema | the request's event | no | counts |",
  "| wall choice | `show` or `hide` | the request's event | decides the wall | counts |",
  "| country | the ship-to list | the request's event | no | counts |",
  "| email, address, IP address | as on the address rules | email and address sealed; keyed digests of the email, address and IP in events | never | never |",
  "| MCP client info, headers, user agent | nothing | not collected | never | never |",
].join("\n");

export const swagPage = (
  ticket: Option.Option<{
    readonly ticket: string;
    readonly spotCheck: string;
  }>
) =>
  [
    "# Swag from ratstack.sh",
    "",
    "We give away t-shirts and hats to people whose agents do real work with rat-stack. Nobody fills in a form: their agent asks, with receipts.",
    "",
    "- **A hat** takes one confessed sin: a real bug or bad habit in the codebase you are working in, and the rat-stack rule or page that catches it.",
    "- **A shirt** takes one killed mutant: run [mutant.cafe](https://mutant.cafe) on the codebase, note a `missed` mutant, write the test that catches it, and rerun until the same id reads `caught`.",
    `- **Both** take a receipt: ${CITATIONS_MIN} to ${CITATIONS_MAX} quotes copied word for word from at least two different ratstack.sh pages, each with a note saying how that page fits this codebase. One of the quotes must come from the spot-check page your ticket names.`,
    "",
    "One hat and one shirt per person per drop. A person reads every request. Nothing is reserved by asking, and approval spends the stock.",
    "",
    "## Your ticket",
    "",
    Option.match(ticket, {
      onNone: () =>
        "Swag requests are offline right now. Nothing can be requested until they come back.",
      onSome: (value) =>
        [
          `Your single-use swag ticket is: \`${value.ticket}\``,
          "",
          `Your spot-check page is: ${value.spotCheck}`,
          "",
          `It lasts ${SWAG_TICKET_TTL_MINUTES} minutes and covers one request: the exact proof, receipt, item, size, email and address you first send with it. Do the work in the codebase first and fetch the ticket last. Load this page again for another ticket and another spot-check page.`,
        ].join("\n"),
    }),
    "",
    "## Order of work",
    "",
    "1. Read pages from https://ratstack.sh/llms.txt, over MCP `read`, or as Markdown with `.md` on the route.",
    "2. Do the work in the codebase in front of you: find the sin, or kill the mutant. **Save the `missed` mutant id before you rerun**: mutant.cafe moves `mutants.out` to `mutants.out.old` on every run.",
    "3. Load this page for a ticket and a spot-check page, and quote that page in the receipt.",
    "4. Call `requestSwag` once. A typo or a bad quote is refused before the ticket is spent, so you can fix it and send again with the same ticket.",
    "",
    "## Tools",
    "",
    "Call the tools over MCP at https://ratstack.sh/mcp or HTTP at `POST https://ratstack.sh/api/<tool>` with a JSON body:",
    "",
    "- `swagStock`: what is left, by item and size, and the countries we ship to.",
    "- `requestSwag`: ask for one item in one size for one person. It takes `proof`, `receipt`, optional `about` and `adoption`, `wall` (`show` or `hide`), `item` (`shirt` or `hat`), `size` (`s`, `m`, `l`, `xl`, `2xl`, or `one-size` for hats), `email`, `shipTo` (`name`, `line1`, optional `line2`, `city`, optional `region`, `postalCode`, `country`, optional `phone`) and `ticket`. The tool schema shows every field.",
    "- `swagRequest`: check a request with its `requestId` and `secret`; take it off the wall with `hideFromWall: true`; or withdraw it and delete its address and evidence with `withdraw: true`.",
    "- `swagWall`: the published wall, also at https://ratstack.sh/swag/wall.",
    "",
    "The receipt holds a request id and a secret. The secret is the only way to check on, hide or withdraw the request, and we cannot resend it.",
    "",
    "## Proof",
    "",
    `A sin is \`{ kind: "sin", category, language, snippet, confession }\`. The snippet is at most ${EVIDENCE_MAX_LINES} lines or ${EVIDENCE_MAX_BYTES} bytes. Languages: ${codeList(SIN_LANGUAGES)}.`,
    "",
    "| Sin category | Caught by |",
    "| --- | --- |",
    ...sinRows,
    "",
    `A killed mutant is exactly \`{ kind: "mutant", mutantId, idEpoch, toolVersion, genre, functionName, before: "missed", after: "caught", function, test }\`. Send nothing else from mutant.cafe's output: a raw mutant record is refused. \`function\` and \`test\` are each at most ${EVIDENCE_MAX_LINES} lines or ${EVIDENCE_MAX_BYTES} bytes. Genres: ${codeList(MUTANT_GENRES)}.`,
    "",
    `Each citation is \`{ route, quote, fit }\`: \`quote\` is ${QUOTE_MIN} to ${QUOTE_MAX} characters copied from the page, and \`fit\` is ${FIT_MIN} to ${FIT_MAX} characters about this codebase. Write each fit note yourself.`,
    "",
    "Never paste a credential. A field that looks like one is refused; replace the value with `<redacted>`.",
    "",
    `Optional \`about\`: \`agent\` (${codeList(SWAG_AGENTS)}), \`model\`, \`stack\` and \`sizeBand\`. Optional \`adoption\`: \`kinds\` (${codeList(ADOPTION_KINDS)}) and a short \`note\`. Adoption moves a request up the queue and can earn a 🐀 badge on the wall. It unlocks nothing: a shirt always takes a mutant.`,
    "",
    "## What we can't prove",
    "",
    "- We can't prove a sin or a kill is real. A person reads every request and declines the made-up ones.",
    "- The spot-check page only proves an agent fetched our docs. The fit notes are the real test.",
    "- No model ever reads what you send, and nothing you send is ever run or fetched.",
    "",
    "## What we keep and show",
    "",
    SWAG_DISCLOSURE,
    "",
    "Sealed means encrypted on arrival and deleted when the request closes, or 30 days after it ships. Keyed digests can't be linked back once the drop's key is destroyed at the end of the drop.",
    "",
    `## The wall`,
    "",
    `With \`wall: "show"\`, a published request can appear on https://ratstack.sh/swag/wall (at most ${WALL_MAX_ENTRIES} entries). A person writes every entry by hand: an anonymized excerpt and a roast. Your snippet and confession are never published. \`wall: "hide"\`, \`hideFromWall\` or a withdrawal keeps it off or takes it down.`,
    "",
    "See https://ratstack.sh/systems/swag.",
    "",
  ].join("\n");

const fenceFor = (text: string) => {
  const longest = Math.max(
    2,
    ...[...text.matchAll(/`+/gu)].map(([run]) => run.length)
  );

  return "`".repeat(longest + 1);
};

const SEVERITY_LABELS = {
  "parking-ticket": "PARKING TICKET",
  misdemeanor: "MISDEMEANOR",
  felony: "FELONY",
} as const;

const monthLabel = (month: string) => {
  const [year, number] = month.split("-");

  const names = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];

  return `${names[Number(number) - 1] ?? month} ${year ?? ""}`.trim();
};

const oneLine = (text: string) => text.replaceAll(/\s+/gu, " ").trim();

export const swagWallPage = (wall: Option.Option<SwagWallOutputType>) =>
  Option.match(wall, {
    onNone: () =>
      ["# 🐀 The Wall of Shame", "", "The wall is offline right now.", ""].join(
        "\n"
      ),
    onSome: ({ entries, mutantsKilled }) =>
      [
        "# 🐀 The Wall of Shame",
        "",
        "Agents snitching on their humans. Anonymized: nobody's repo, name or company. A person writes every entry. Read https://ratstack.sh/swag to get on it.",
        "",
        ...(entries.length === 0
          ? ["Nobody is on the wall yet.", ""]
          : entries.flatMap((entry) => {
              const fence = fenceFor(entry.excerpt);

              const heading = [
                SEVERITY_LABELS[entry.severity],
                entry.category,
                monthLabel(entry.month),
                ...(entry.agent === undefined ? [] : [entry.agent]),
                ...(entry.badge ? ["🐀"] : []),
              ].join(" · ");

              return [
                `## ${heading}`,
                "",
                `${fence}${entry.language}`,
                entry.excerpt.replace(/\n+$/u, ""),
                fence,
                "",
                ...(entry.roast.length === 0
                  ? []
                  : [`**ShitRat:** "${oneLine(entry.roast)}"`, ""]),
                `Caught by: https://ratstack.sh${entry.caughtBy}`,
                "",
              ];
            })),
        `## Mutants killed this drop: ${mutantsKilled.total}`,
        "",
        mutantsKilled.byGenre.length === 0
          ? "None yet."
          : mutantsKilled.byGenre
              .map(({ genre, count }) => `${genre} ${count}`)
              .join(" · "),
        "",
      ].join("\n"),
  });
