import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { serialize } from "node:v8";

import { Effect, Schema } from "effect";

import { CommitBatch } from "../src/Wiki/CommitBatch.command.ts";
import { WikiIndexStore } from "../src/Wiki/Index/WikiIndexStore.ts";
import { Operator } from "../src/Wiki/Operator.context.ts";
import { WikiOperatorApi } from "../src/Wiki/OperatorApi.api.ts";
import { WikiValidationRejected } from "../src/Wiki/Rejections.rejection.ts";
import { Wiki } from "../src/Wiki/Wiki.aggregate.ts";
import { actor, authorized, site, upsert, world } from "./wiki-test-world.ts";

const page = (index: number) => {
  const link = index === 0 ? "" : `[Previous](/wiki/page-${index - 1}). `;

  return upsert(
    `page-${index}`,
    `${link}${"A retained statement about a design decision. ".repeat(73)}`
  );
};

const { control, layer } = world();

await Effect.runPromise(
  Effect.gen(function* measureCapacity() {
    const aggregate = yield* Wiki;
    const index = yield* WikiIndexStore;
    const operator = yield* WikiOperatorApi.clientInProcess;
    const perBatch = 128;
    const batches = 8;
    const timings = [];
    let peakEventJson = 0;

    for (let revision = 0; revision < batches; revision += 1) {
      const changes = Array.from({ length: perBatch }, (_, offset) =>
        page(revision * perBatch + offset)
      );

      const started = performance.now();

      const commit = yield* aggregate.send(
        site,
        new CommitBatch({ expectedHeadRevision: revision, changes })
      );

      const wrote = performance.now();

      yield* control.drain;
      timings.push({
        revision: revision + 1,
        commitMs: wrote - started,
        projectionMs: performance.now() - wrote,
      });
      peakEventJson = Math.max(
        peakEventJson,
        Buffer.byteLength(JSON.stringify(commit.events[0]))
      );
    }

    const state = yield* aggregate.get(site);
    const row = yield* index.get(site);
    const meta = { state, version: state.head.revision };
    const source = Object.values(state.head.pages);

    const sourceUnits = source
      .map(({ text }) => text.length)
      .reduce((sum, size) => sum + size, 0);

    const edges = [...(row?.backlinks.values() ?? [])].flatMap((links) => [
      ...links,
    ]).length;

    assert.ok(row);
    assert.equal(source.length, 1024);
    assert.deepEqual(row.head, state.head);
    assert.equal(edges, 1023);
    assert.deepEqual(control.failures, []);

    const oversized = upsert("page-0", "x".repeat(128_000));

    const overflow = [
      { changes: [page(1024)], file: "wiki candidate" },
      { changes: [oversized], file: oversized.sourcePath },
      {
        changes: Array.from({ length: perBatch }, (_, offset) =>
          upsert(`page-${offset}`, "x".repeat(120_000))
        ),
        file: "wiki candidate",
      },
    ];

    for (const { changes, file } of overflow) {
      const denied = yield* Effect.flip(
        operator.ValidateBatch(
          site,
          { expectedHeadRevision: batches, changes },
          authorized
        )
      );

      assert.ok(Schema.is(WikiValidationRejected)(denied));
      const [issue] = denied.diagnostics;

      assert.equal(issue?.file, file);
      assert.equal(issue.line, 1);
      assert.equal(issue.what, "The candidate exceeds the wiki source budget.");
    }

    assert.deepEqual(yield* aggregate.get(site), state);

    const edited = page(source.length - 1);

    const edit = yield* aggregate.send(
      site,
      new CommitBatch({
        expectedHeadRevision: batches,
        changes: [{ ...edited, text: `${edited.text}\n\nA later note.` }],
      })
    );

    assert.equal(edit.events.length, 1);
    const [onePageEvent] = edit.events;

    assert.ok(onePageEvent);
    assert.equal(onePageEvent.delta.pages.length, 1);
    assert.equal(onePageEvent.read.titles.length, source.length);

    yield* control.drain;
    assert.deepEqual(control.failures, []);
    assert.equal((yield* index.get(site))?.head.revision, batches + 1);

    yield* Effect.logInfo("Wiki memory capacity", {
      pages: source.length,
      sourceUnits,
      edges,
      peakEventJson,
      onePageEventJson: Buffer.byteLength(JSON.stringify(onePageEvent)),
      graphJson: Buffer.byteLength(JSON.stringify(row.graph)),
      metaJson: Buffer.byteLength(JSON.stringify(meta)),
      metaV8: serialize(meta).byteLength,
      timings,
    });
  }).pipe(
    Effect.scoped,
    Effect.provideService(Operator, actor),
    Effect.provide(layer)
  )
);
