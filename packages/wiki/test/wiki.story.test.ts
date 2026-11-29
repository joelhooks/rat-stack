import * as Domain from "@alchemy.run/domain";
import { Story } from "@alchemy.run/domain/Story";
import { expect, it } from "@effect/vitest";
import { ContentBuildError } from "@rat-stack/lore/wiki-compiler";
import { Cause, Effect, Exit, Schema } from "effect";

import {
  CommitBatch,
  RollbackToRevision,
  ValidateBatch,
  WikiRevisionPublished,
} from "../src/Wiki/batch.ts";
import { WikiIndexStore } from "../src/Wiki/Index/WikiIndexStore.ts";
import { wikiIndexMemory } from "../src/Wiki/Index/WikiMemory.ts";
import { Operator } from "../src/Wiki/Operator.context.ts";
import { WikiOperatorApi } from "../src/Wiki/OperatorApi.api.ts";
import { WikiPublicApi } from "../src/Wiki/PublicApi.api.ts";
import {
  PageOrRevisionNotFound,
  RevisionConflict,
  WikiValidationRejected,
} from "../src/Wiki/Rejections.rejection.ts";
import { Wiki } from "../src/Wiki/Wiki.aggregate.ts";
import { WikiModel } from "../src/Wiki/Wiki.model.ts";
import { WikiHistory } from "../src/Wiki/WikiHistory.view.ts";
import { DeletePage, PutRedirect, RenamePage } from "../src/Wiki/WikiValues.ts";
import {
  actor,
  authorized,
  handlers,
  policy,
  site,
  upsert,
  wiki,
  world,
} from "./wiki-test-world.ts";

const story = Story.make(WikiModel, { layer: handlers });

const expectEvents = Story.then;

const source = upsert("source", "The claim. {#claim}");

const caller = upsert(
  "caller",
  'Read [the claim](/wiki/source#claim).\n\n<Ref target="/wiki/source#claim" />'
);

const write = { expectedHeadRevision: 0, changes: [source, caller] };

const referencePage = (name: string) => ({
  group: "wiki",
  id: `/wiki/${name}`,
  title: name,
  url: `https://example.test/wiki/${name}`,
});

const first = new WikiRevisionPublished({
  delta: {
    revision: 1,
    restoredRevision: null,
    redirects: [],
    pages: [source, caller].map(({ route, sourcePath, text }) => ({
      route,
      value: { sourcePath, text },
    })),
  },
  read: {
    titles: [
      [source.route, "source"],
      [caller.route, "caller"],
    ],
    graph: {
      nodes: [],
      edges: [
        {
          kind: "link",
          from: referencePage("caller"),
          to: referencePage("source"),
        },
      ],
    },
    backlinks: [[source.route, [[caller.route, "Read the claim."]]]],
  },
  warnings: [],
});

it("the native Domain model is complete", () => {
  expect(Domain.verify(WikiModel)).toEqual([]);
});

it.effect("validation writes no revision; commits and rollback append", () =>
  story(
    Story.provide(Operator, actor),
    Story.when(wiki, new ValidateBatch(write)),
    expectEvents(wiki),
    Story.when(wiki, new CommitBatch(write)),
    expectEvents(wiki, first),
    Story.when(
      wiki,
      new RollbackToRevision({ expectedHeadRevision: 1, revision: 0 })
    ),
    expectEvents(
      wiki,
      new WikiRevisionPublished({
        delta: {
          revision: 2,
          restoredRevision: 0,
          redirects: [],
          pages: [source, caller].map(({ route }) => ({ route, value: null })),
        },
        read: { titles: [], graph: { nodes: [], edges: [] }, backlinks: [] },
        warnings: [],
      })
    ),
    Story.when(
      wiki,
      new RollbackToRevision({ expectedHeadRevision: 2, revision: 1 })
    ),
    expectEvents(
      wiki,
      new WikiRevisionPublished({
        delta: { ...first.delta, revision: 3, restoredRevision: 1 },
        read: first.read,
        warnings: [],
      })
    ),
    Story.view(WikiHistory, wiki, { headRevision: 3 })
  )
);

it.effect("a projection gap leaves the last applied revision intact", () =>
  Effect.gen(function* rejectGap() {
    const index = yield* WikiIndexStore;

    yield* index.record(site, first);

    const before = yield* index.get(site);

    const gap = new WikiRevisionPublished({
      read: first.read,
      warnings: first.warnings,
      delta: { ...first.delta, revision: 3 },
    });

    const result = yield* Effect.exit(index.record(site, gap));

    expect(Exit.isFailure(result) && Cause.pretty(result.cause)).toContain(
      "The wiki index needs the preceding revision."
    );
    expect(yield* index.get(site)).toEqual(before);
  }).pipe(Effect.provide(wikiIndexMemory()))
);

it.effect("a real anchor warning is recorded on the accepted revision", () => {
  const { layer } = world();

  return Effect.gen(function* publishWithWarning() {
    const commands = yield* Wiki;
    const page = upsert("warning", "## Repeated\n\n## Repeated");

    const committed = yield* commands.send(
      site,
      new CommitBatch({ expectedHeadRevision: 0, changes: [page] })
    );

    expect(committed.events[0]?.warnings).toEqual([
      expect.objectContaining({
        file: page.sourcePath,
        line: 7,
        severity: "warning",
      }),
    ]);
  }).pipe(Effect.provideService(Operator, actor), Effect.provide(layer));
});

it.effect("rollback still uses the current site policy", () =>
  story(
    Story.provide(Operator, {
      authenticated: true,
      sites: { [site]: { ...policy, publicRoutes: ["/elsewhere"] } },
    }),
    Story.given(wiki, first),
    Story.when(
      wiki,
      new RollbackToRevision({ expectedHeadRevision: 1, revision: 1 })
    ),
    Story.rejected(
      new WikiValidationRejected({
        diagnostics: [source, caller].map((page) => ({
          file: page.sourcePath,
          line: 1,
          severity: "error",
          what: "The route is outside the public wiki allowlist.",
          why: "Wiki writes publish to a public read surface.",
          fix: "Choose an approved public route.",
        })),
      })
    ),
    expectEvents(wiki)
  )
);

it.effect("rejects stale heads and missing targets without appending", () =>
  story(
    Story.provide(Operator, actor),
    Story.given(wiki, first),
    Story.when(wiki, new CommitBatch(write)),
    Story.rejected(new RevisionConflict({ expected: 0, actual: 1 })),
    Story.when(
      wiki,
      new RollbackToRevision({ expectedHeadRevision: 1, revision: 9 })
    ),
    Story.rejected(
      new PageOrRevisionNotFound({ kind: "revision", value: "9" })
    ),
    Story.when(
      wiki,
      new CommitBatch({
        expectedHeadRevision: 1,
        changes: [DeletePage.make({ route: "/wiki/absent" })],
      })
    ),
    Story.rejected(
      new PageOrRevisionNotFound({ kind: "page", value: "/wiki/absent" })
    ),
    expectEvents(wiki)
  )
);

it.effect("rejects a public leak before it enters revision history", () =>
  story(
    Story.provide(Operator, actor),
    Story.when(
      wiki,
      new CommitBatch({
        expectedHeadRevision: 0,
        changes: [upsert("secret", "Read the `.env` file.")],
      })
    ),
    Story.rejected(
      new WikiValidationRejected({
        diagnostics: [
          {
            file: ".brain/resources/wiki/secret.svx",
            line: 5,
            severity: "error",
            what: "The candidate contains material barred from the public wiki.",
            why: "Wiki writes publish to a public read surface.",
            fix: "Remove the credential, private path, transcript reference, or host details before retrying.",
          },
        ],
      })
    ),
    expectEvents(wiki)
  )
);

it.effect("a rename must preserve links and Refs in the same commit", () => {
  const { control, layer } = world();

  return Effect.gen(function* renameWithCallers() {
    const operator = yield* WikiOperatorApi.clientInProcess;
    const reader = yield* WikiPublicApi.clientInProcess;
    const destination = upsert("renamed", "The claim. {#claim}");

    const rename = RenamePage.make({
      from: source.route,
      to: destination.route,
      sourcePath: destination.sourcePath,
    });

    yield* operator.CommitBatch(site, write, authorized);

    const denied = yield* Effect.flip(
      operator.CommitBatch(
        site,
        { expectedHeadRevision: 1, changes: [rename] },
        authorized
      )
    );

    expect(denied._tag).toBe("WikiValidationRejected");

    if (Schema.is(WikiValidationRejected)(denied)) {
      expect(
        denied.diagnostics.map(({ file, line }) => ({ file, line }))
      ).toEqual([
        { file: caller.sourcePath, line: 5 },
        { file: caller.sourcePath, line: 7 },
      ]);
    }

    const fixedCaller = {
      ...caller,
      text: caller.text.replaceAll(source.route, destination.route),
    };

    yield* operator.CommitBatch(
      site,
      {
        expectedHeadRevision: 1,
        changes: [
          rename,
          fixedCaller,
          PutRedirect.make({
            route: source.route,
            destination: destination.route,
            sourcePath: destination.sourcePath,
            line: 1,
          }),
        ],
      },
      authorized
    );
    yield* control.drain;

    const redirect = yield* reader.WikiPage({ site, route: source.route });
    const renamed = yield* reader.WikiPage({ site, route: destination.route });
    const history = yield* operator.WikiHistory.get(site, authorized);
    expect(redirect._tag).toBe("Redirect");
    expect(redirect).toMatchObject({
      route: source.route,
      revision: 2,
      destination: destination.route,
    });
    expect(renamed._tag).toBe("Page");
    expect(renamed).toMatchObject({
      route: destination.route,
      revision: 2,
      title: "source",
      text: source.text,
    });
    expect(history?.revisions.map(({ revision }) => revision)).toEqual([1, 2]);
  }).pipe(Effect.scoped, Effect.provide(layer));
});

it.effect(
  "malformed source rejections retain a typed cause in the native schema",
  () => {
    const { layer } = world();

    return Effect.gen(function* serializeRejection() {
      const operator = yield* WikiOperatorApi.clientInProcess;

      const malformed = {
        ...source,
        text: "---\ntitle: [unterminated\n---\n\nClaim.",
      };

      const denied = yield* Effect.flip(
        operator.ValidateBatch(
          site,
          {
            expectedHeadRevision: 0,
            changes: [malformed],
          },
          authorized
        )
      );

      expect(denied._tag).toBe("WikiValidationRejected");

      if (Schema.is(WikiValidationRejected)(denied)) {
        const encoded = yield* Schema.encodeEffect(WikiValidationRejected)(
          denied
        );

        const decoded = yield* Schema.decodeEffect(WikiValidationRejected)(
          encoded
        );

        const [issue] = decoded.diagnostics;

        expect(Schema.is(ContentBuildError)(issue?.cause)).toBe(true);
        expect(issue).toMatchObject({
          file: source.sourcePath,
          line: 1,
          severity: "error",
        });
      }
    }).pipe(Effect.scoped, Effect.provide(layer));
  }
);

it.effect(
  "the operator Api authenticates writes; the public Api can only read",
  () => {
    const { control, layer } = world();

    return Effect.gen(function* operatorAndPublic() {
      const operator = yield* WikiOperatorApi.clientInProcess;
      const reader = yield* WikiPublicApi.clientInProcess;
      const denied = yield* operator.CommitBatch(site, write).pipe(Effect.flip);
      expect(denied._tag).toBe("Unauthorized");
      expect(Object.keys(reader).toSorted()).toEqual([
        "WikiBacklinks",
        "WikiGraph",
        "WikiPage",
      ]);

      const validated = yield* operator.ValidateBatch(site, write, authorized);
      expect(validated).toMatchObject({
        version: 0,
        reply: { headRevision: 0 },
      });
      yield* operator.CommitBatch(site, write, authorized);
      yield* control.drain;

      const page = yield* reader.WikiPage({ site, route: source.route });

      const backlinks = yield* reader.WikiBacklinks({
        site,
        route: source.route,
      });

      const graph = yield* reader.WikiGraph({ site });
      const history = yield* operator.WikiHistory.get(site, authorized);
      expect(page._tag).toBe("Page");
      expect(page).toMatchObject({
        revision: 1,
        route: source.route,
        title: "source",
        text: source.text,
      });
      expect(backlinks).toEqual({
        revision: 1,
        links: [{ route: caller.route, context: "Read the claim." }],
      });
      expect(graph.revision).toBe(1);
      expect(history?.headRevision).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layer));
  }
);
