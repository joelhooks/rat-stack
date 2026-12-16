import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { DomUtils, parseDocument } from "htmlparser2";

import { readerBodyFlags } from "../../site/scripts/reader-body-flags.ts";
import { readerCafeFlags } from "../../site/scripts/reader-cafe-flags.ts";
import { prepareReaderSiteInputs } from "../../site/scripts/reader-site-inputs.ts";
import { ReaderFlags } from "../src/client/reader/model.js";
import { CafePage, ReaderSource } from "../src/reader-cafe.js";
import { renderAllStarsPage } from "../src/server/all-stars-effect-ui.js";
import { renderReaderFixture } from "./reader-render-fixture.js";

const htmlText = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

it.effect(
  "every seed profile renders as prerendered HTML",
  () =>
    Effect.gen(function* renderProfiles() {
      const inputs = yield* prepareReaderSiteInputs;

      const flags = yield* readerBodyFlags("https://ratstack.sh", inputs).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ReaderFlags)))
      );

      expect(inputs.cafe.people.map((person) => person.id)).toEqual(
        expect.arrayContaining([
          "devinjameson",
          "effect-ts",
          "jem-computer",
          "sam-goodwin",
        ])
      );

      for (const person of inputs.cafe.people) {
        const page = flags.find(
          (candidate) => candidate.page.path === `/community/${person.id}`
        );

        expect(page, person.id).toBeDefined();

        if (page === undefined) {
          return;
        }

        const rendered = yield* renderReaderFixture(page);

        expect(page.heading).toBe(person.name);
        expect(rendered.html).toContain(`src="${person.avatar.path}"`);
        expect(rendered.html).toContain("To be removed from this page");

        for (const fact of person.bio) {
          expect(rendered.html).toContain(htmlText(fact.source));
        }
      }

      const index = (yield* readerCafeFlags(
        "https://ratstack.sh",
        inputs
      )).find((candidate) => candidate.page.path === "/community");

      expect(index?.heading).toBe("Ratstack community");

      if (index === undefined) {
        return;
      }

      const page = yield* Schema.decodeUnknownEffect(ReaderSource)(index);

      const cafe = yield* page.cafe.pipe(
        Option.filter(CafePage.guards.AllStars),
        Effect.fromOption
      );

      const cards = yield* renderAllStarsPage(page, cafe, {
        entryScript: "/assets/all-stars-effect-ui-test.js",
        modulePreloads: [],
        stylesheets: [],
      });

      const text = DomUtils.textContent(parseDocument(cards.html));

      for (const person of inputs.cafe.people) {
        expect(cards.html).toContain(`src="${person.avatar.path}"`);
        expect(cards.html).toContain(`href="/community/${person.id}"`);
        expect(text).toContain(person.bio[0].text);
      }

      expect(cards.html).toContain('href="/community">community</a>');
    }).pipe(Effect.provide(NodeServices.layer)),
  { timeout: 30_000 }
);
