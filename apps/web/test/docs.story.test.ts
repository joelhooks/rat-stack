import { Story } from "@effect/ui/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

import { ReadDoc, ReplaceUrl, SearchDocs } from "../src/client/docs/command.js";
import { DocsPage } from "../src/client/docs/component.js";
import { Message } from "../src/client/docs/message.js";
import { Model, ReadState, SearchState } from "../src/client/docs/model.js";
import { AppRoute, parseRoute } from "../src/features/route.js";
import {
  changedUrl,
  docsDocument,
  docsResult,
  readPath,
} from "./docs-fixture.js";

it.effect.prop(
  "a stale search success or failure cannot replace the latest result",
  { query: Schema.String },
  ({ query }) =>
    Effect.gen(function* searchHistory() {
      const story = yield* Story.make(DocsPage, {});
      const firstQuery = `first:${query}`.trim();
      const secondQuery = `second:${query}`.trim();
      const older = docsResult("Older result");
      const latest = docsResult("Latest result");

      story
        .send(Message.SubmittedSearch({ value: ` ${firstQuery} ` }))
        .expectHas(SearchDocs.make({ generation: 1, query: firstQuery }))
        .resolve(ReplaceUrl, Message.CompletedReplaceUrl())
        .keepPending(SearchDocs.make({ generation: 1, query: firstQuery }))
        .send(Message.SubmittedSearch({ value: ` ${secondQuery} ` }))
        .expectHas(SearchDocs.make({ generation: 2, query: secondQuery }))
        .resolve(ReplaceUrl, Message.CompletedReplaceUrl())
        .resolve(
          SearchDocs.make({ generation: 2, query: secondQuery }),
          Message.SucceededSearch({ generation: 2, result: latest })
        )
        .resolve(
          SearchDocs.make({ generation: 1, query: firstQuery }),
          Message.SucceededSearch({ generation: 1, result: older })
        )
        .send(Message.FailedSearch({ generation: 1 }))
        .expectNone();

      expect(story.model.query).toBe(secondQuery);
      expect(story.model.search).toEqual(
        SearchState.Loaded({ result: latest })
      );
    })
);

it.effect("hash-only changes retain an edited search and a loaded read", () =>
  Effect.gen(function* hashOnlyPopstate() {
    const story = yield* Story.make(DocsPage, {});

    story
      .send(changedUrl("/search"))
      .send(Message.SubmittedSearch({ value: "cartridges" }))
      .resolve(ReplaceUrl, Message.CompletedReplaceUrl())
      .resolve(
        SearchDocs,
        Message.SucceededSearch({
          generation: 2,
          result: docsResult("Cartridges"),
        })
      )
      .send(Message.UpdatedQuery({ value: "draft" }));

    const search = story.model;

    story.send(changedUrl("/search?q=cartridges#matches")).expectNone();
    expect(story.model).toEqual(search);

    story.send(changedUrl(readPath)).resolve(
      ReadDoc,
      Message.SucceededRead({
        document: docsDocument,
        generation: 3,
      })
    );

    const read = story.model;

    story.send(changedUrl(`${readPath}#document`)).expectNone();
    expect(story.model).toEqual(read);
  })
);

const typedQuery = Schema.String.check(
  Schema.makeFilter((text) => !/\p{Cs}/u.test(text))
);

it.effect.prop(
  "the URL written by a submission opens the same trimmed query",
  { value: typedQuery },
  ({ value }) =>
    Effect.gen(function* searchUrlRoundTrip() {
      const story = yield* Story.make(DocsPage, {});
      story.send(Message.SubmittedSearch({ value }));

      const query = value.trim();

      if (query.length === 0) {
        story.expectNone();

        return;
      }

      const path = `/search?${new URLSearchParams({ q: query })}`;
      story.expectHas(ReplaceUrl.make({ url: path }));
      expect(parseRoute(`https://ratstack.sh${path}`)).toEqual(
        AppRoute.Search({ q: Option.some(query) })
      );
      story.resolve(ReplaceUrl, Message.CompletedReplaceUrl());
      story.resolve(SearchDocs, Message.FailedSearch({ generation: 1 }));
    })
);

it.effect.prop(
  "late read results cannot replace a newer route",
  { query: typedQuery },
  ({ query }) =>
    Effect.gen(function* lateRead() {
      const story = yield* Story.make(DocsPage, {});
      const opened = `/search?${new URLSearchParams({ q: `next:${query}` })}`;

      story
        .send(changedUrl(readPath))
        .expectHas(ReadDoc.make({ generation: 1, id: docsDocument.id }))
        .keepPending(ReadDoc)
        .send(changedUrl(opened))
        .resolve(
          ReadDoc,
          Message.SucceededRead({ document: docsDocument, generation: 1 })
        )
        .resolve(SearchDocs, Message.FailedSearch({ generation: 2 }))
        .expectNone();

      expect(story.model.read).toEqual(ReadState.Idle());
      expect(story.model.route).toEqual(
        parseRoute(`https://ratstack.sh${opened}`)
      );
    })
);

it.effect.prop(
  "generated messages preserve a schema-valid model without mutating it",
  { message: Message, model: Model },
  ({ message, model }) =>
    Effect.gen(function* validModel() {
      const story = Story.start(DocsPage, {});
      const encode = Schema.encodeEffect(Schema.toCodecJson(Model));
      const before = yield* encode(model);

      story.given(model).send(message);

      expect(Schema.is(Model)(story.model)).toBe(true);
      expect(yield* encode(model)).toEqual(before);
    })
);
