import { expect, it } from "@effect/vitest";
import { linkGlossaryMarkdown } from "@rat-stack/lore/wiki-compiler";
import { Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { linkGlossaryHtml } from "../scripts/content-lib.ts";
import { glossaryFirstUseWarnings } from "../scripts/glossary-first-use.ts";

const glossaryTerm = Arbitrary.array(
  Arbitrary.schema(Schema.Literals(["a", "b", "c", "d"])),
  { maxLength: 12, minLength: 2 }
).pipe(Arbitrary.map((letters) => letters.join("")));

it.prop(
  "a later definition or link cannot excuse an unexplained first mention",
  { term: glossaryTerm, upper: Arbitrary.schema(Schema.Boolean) },
  ({ term, upper }) => {
    const mention = upper ? term.toUpperCase() : term;
    const entries = [{ routePath: "/glossary", summary: "A job", term }];
    const source = `Use ${mention} here.\n\n[${term}](/glossary) is a job.`;
    expect(glossaryFirstUseWarnings("page.md", source, entries)).toEqual([
      { file: "page.md", line: 1, target: "/glossary", term },
    ]);
  }
);

it.prop(
  "definitions and links at first use keep later mentions quiet",
  {
    form: Arbitrary.schema(
      Schema.Literals(["is", "means", "colon", "link", "reference"])
    ),
    term: glossaryTerm,
  },
  ({ term, form }) => {
    const first = {
      colon: `**${term}**: a job.`,
      is: `A **${term}** is a job.`,
      link: `[${term}](/glossary) does a job.`,
      means: `${term} means a job.`,
      reference: `[${term}][definition] does a job.\n\n[definition]: /glossary`,
    };

    expect(
      glossaryFirstUseWarnings("page.md", `${first[form]}\n\nUse ${term}.`, [
        { routePath: "/glossary", summary: "A job", term },
      ])
    ).toEqual([]);
  }
);

it.prop(
  "code, quotes, headings, tables and word fragments do not consume first use",
  { term: glossaryTerm },
  ({ term }) => {
    const source = `# ${term}\n\n> ${term}\n\n\`${term}\`\n\n~~~text\n${term}\n~~~\n\n| Term |\n| --- |\n| ${term} |\n\nx${term}x\n\nUse ${term}.`;

    const warnings = glossaryFirstUseWarnings("page.md", source, [
      { routePath: "/glossary", summary: "A job", term },
    ]);

    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.line).toBe(source.split("\n").length);
  }
);

const ordinaryTerm = Arbitrary.array(
  Arbitrary.schema(Schema.Literals(["e", "f", "g", "h"])),
  { maxLength: 12, minLength: 2 }
).pipe(Arbitrary.map((letters) => letters.join("")));

const prose = Arbitrary.array(
  Arbitrary.schema(Schema.Literals(["some", "words", "around", "here"])),
  { maxLength: 12, minLength: 0 }
).pipe(Arbitrary.map((words) => words.join(" ")));

it.prop(
  "acronyms require exact case while ordinary terms match every case",
  {
    acronym: glossaryTerm,
    ordinary: ordinaryTerm,
    prefix: prose,
    suffix: prose,
  },
  ({ acronym, ordinary, prefix, suffix }) => {
    const upper = acronym.toUpperCase();
    const mixed = `${acronym[0]?.toUpperCase()}${acronym.slice(1)}`;

    const entries = [upper, ordinary].map((term) => ({
      routePath: "/glossary",
      summary: "A job",
      term,
    }));

    for (const mention of [acronym, mixed]) {
      for (const word of [
        ordinary,
        ordinary.toUpperCase(),
        `${ordinary[0]?.toUpperCase()}${ordinary.slice(1)}`,
      ]) {
        const source = `${prefix} ${mention} and ${word} ${suffix}.`;
        expect(
          glossaryFirstUseWarnings("page.md", source, entries).map(
            (warning) => warning.term
          )
        ).toEqual([ordinary]);
      }
    }

    const source = `${prefix} ${acronym} and ${mixed}.\n\n${upper} ${suffix}.`;
    expect(glossaryFirstUseWarnings("page.md", source, entries)).toEqual([
      { file: "page.md", line: 3, target: "/glossary", term: upper },
    ]);
  }
);

it("matches punctuation literally and does not let a later link hide a mention in the same paragraph", () => {
  expect(
    glossaryFirstUseWarnings("page.md", "Use a+b, then [a+b](/glossary).", [
      { routePath: "/glossary", summary: "A job", term: "a+b" },
    ])
  ).toEqual([{ file: "page.md", line: 1, target: "/glossary", term: "a+b" }]);
});

it("links only the first eligible prose span, respecting longest terms and teaching routes", () => {
  const terms = ["Effect", "Effect UI", "actor", "port"].map((term) => ({
    term,
    routePath: term === "actor" ? "/self" : "/other",
    summary: "Definition",
  }));

  const prefix =
    "---\ntitle: Effect UI\n---\n# Effect UI\n\n`Effect` [Effect UI](https://example.org) <a href='/other'>Effect</a> https://example.org/port αport porté\n\n~~~\nEffect UI\n~~~\n\n";

  const body =
    "Effect UI uses Effect. Effect UI and Effect. An actor and a port.";

  const suffix = "\n\n## Connections\n\n- actor and port";
  expect(linkGlossaryMarkdown(prefix + body + suffix, terms, "/self")).toBe(
    `${
      prefix
    }[Effect UI](/glossary#effect-ui) uses [Effect](/glossary#effect). Effect UI and Effect. An actor and a [port](/glossary#port).${
      suffix
    }`
  );

  const html = `<main><h1>Effect</h1><a href="/other">Effect UI</a><code>Effect</code><pre>port</pre><p>${
    body
  }</p></main>`;

  expect(linkGlossaryHtml(html, terms, "/self")).toBe(
    html.replace(
      body,
      '<a href="/glossary#effect-ui">Effect UI</a> uses <a href="/glossary#effect">Effect</a>. Effect UI and Effect. An actor and a <a href="/glossary#port">port</a>.'
    )
  );
});
