import * as InMemory from "@alchemy.run/domain/InMemory";
import { Story } from "@alchemy.run/domain/Story";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { ChangeDecided } from "../src/change-decided.event.ts";
import { DecideChange } from "../src/decide-change.command.ts";
import { Operator } from "../src/operator.context.ts";
import { RecordSnapshot } from "../src/record-snapshot.command.ts";
import { SurfaceChanged } from "../src/surface-changed.event.ts";
import { Unauthorized } from "../src/unauthorized.rejection.ts";
import { UnknownSnapshot } from "../src/unknown-snapshot.rejection.ts";
import { SurfaceId } from "../src/values.ts";
import { VendorChanges } from "../src/vendor-changes.query.ts";
import { VendorSurface } from "../src/vendor-surface.aggregate.ts";
import { VendorWatchIndex } from "../src/vendor-watch-index.projection.ts";
import {
  makeVendorWatchMemory,
  VendorWatchMemory,
} from "../src/vendor-watch-memory.ts";
import { VendorWatchStore } from "../src/vendor-watch-store.ts";
import type { VendorWatchIndexRow } from "../src/vendor-watch-store.ts";
import { VendorWatch, VendorWatchHandlers } from "../src/vendor-watch.model.ts";

const story = Story.make(VendorWatch, {
  layer: VendorWatchHandlers.pipe(Layer.provide(VendorWatchMemory)),
});

const expectEvents = Story.then;

const surface = VendorSurface.ref(SurfaceId.make("acme-mail:openapi"));

const weekAt = (week: number): DateTime.Utc =>
  DateTime.makeUnsafe((1_700_000_000 + week * 7 * 86_400) * 1000);

const v1Entries = [
  { key: "POST /v1/emails", signature: "req:v1->201" },
  { key: "GET /v1/events", signature: "req:v1->200" },
];

const v2Entries = [
  { key: "POST /v1/emails", signature: "req:v2+idempotency->201" },
  { key: "POST /v1/emails/bulk", signature: "req:v1->202" },
];

it.effect(
  "emits zero events on unchanged weekly polls, computes structured diffs on change, and triages decisions",
  () =>
    story(
      Story.provide(Operator, { authenticated: true }),
      Story.when(
        surface,
        new DecideChange({
          contentSha256: "missing-sha",
          decision: "keep",
          reason: "nope",
          targetDesk: null,
          decidedAt: weekAt(0),
        })
      ),
      Story.rejected(new UnknownSnapshot({ requestedSha256: "missing-sha" })),
      Story.when(
        surface,
        new RecordSnapshot({
          kind: "openapi",
          sourceUrl: "https://api.acme-mail.example/openapi.json",
          contentSha256: "sha256-v1",
          entries: v1Entries,
          observedAt: weekAt(1),
        })
      ),
      expectEvents(
        surface,
        new SurfaceChanged({
          kind: "openapi",
          sourceUrl: "https://api.acme-mail.example/openapi.json",
          previousSha256: null,
          contentSha256: "sha256-v1",
          entries: v1Entries,
          diff: {
            added: ["GET /v1/events", "POST /v1/emails"],
            modified: [],
            removed: [],
          },
          observedAt: weekAt(1),
        })
      ),
      Story.when(
        surface,
        new RecordSnapshot({
          kind: "openapi",
          sourceUrl: "https://api.acme-mail.example/openapi.json",
          contentSha256: "sha256-v1",
          entries: v1Entries,
          observedAt: weekAt(2),
        })
      ),
      expectEvents(surface),
      Story.when(
        surface,
        new RecordSnapshot({
          kind: "openapi",
          sourceUrl: "https://api.acme-mail.example/openapi.json",
          contentSha256: "sha256-v2",
          entries: v2Entries,
          observedAt: weekAt(3),
        })
      ),
      expectEvents(
        surface,
        new SurfaceChanged({
          kind: "openapi",
          sourceUrl: "https://api.acme-mail.example/openapi.json",
          previousSha256: "sha256-v1",
          contentSha256: "sha256-v2",
          entries: v2Entries,
          diff: {
            added: ["POST /v1/emails/bulk"],
            modified: ["POST /v1/emails"],
            removed: ["GET /v1/events"],
          },
          observedAt: weekAt(3),
        })
      ),
      Story.when(
        surface,
        new DecideChange({
          contentSha256: "sha256-v2",
          decision: "route-to-desk",
          reason: "new bulk endpoint + idempotency support",
          targetDesk: "mail-desk",
          decidedAt: weekAt(3),
        })
      ),
      expectEvents(
        surface,
        new ChangeDecided({
          contentSha256: "sha256-v2",
          decision: "route-to-desk",
          reason: "new bulk endpoint + idempotency support",
          targetDesk: "mail-desk",
          decidedAt: weekAt(3),
        })
      ),
      Story.query(VendorChanges, {}, [
        {
          surfaceId: surface.id,
          contentSha256: "sha256-v2",
          decision: "route-to-desk",
          targetDesk: "mail-desk",
        },
        {
          surfaceId: surface.id,
          contentSha256: "sha256-v1",
          decision: "pending",
        },
      ]),
      Story.query(VendorChanges, { pendingOnly: true }, [
        {
          surfaceId: surface.id,
          contentSha256: "sha256-v1",
          decision: "pending",
        },
      ])
    )
);

it.effect("refuses VendorChanges query without an authenticated operator", () =>
  story(Story.query(VendorChanges, {}), Story.rejected(new Unauthorized()))
);

it.live(
  "Rung 1 chaos drill: wipes the replaceable vendor-watch index and replays to 100% parity",
  () =>
    Effect.gen(function* runVendorWatchReplay() {
      const platform = InMemory.make({ manual: true });
      const memory = yield* makeVendorWatchMemory;
      const recordedLog = yield* Ref.make<readonly VendorWatchIndexRow[]>([]);

      const capturingStore = Layer.succeed(
        VendorWatchStore,
        VendorWatchStore.of({
          ...memory.service,
          record: Effect.fn("ChaosVendorStore.record")(function* record(rows) {
            yield* memory.service.record(rows);
            yield* Ref.update(recordedLog, (all) => [...all, ...rows]);
          }),
        })
      );

      const world = VendorWatch.layer(VendorWatchHandlers).pipe(
        Layer.provide(Layer.mergeAll(platform.layer, capturingStore))
      );

      yield* Effect.gen(function* wipeAndReplay() {
        const surfaces = yield* VendorSurface;
        const id = SurfaceId.make("acme-mail:openapi");

        yield* surfaces.send(
          id,
          new RecordSnapshot({
            kind: "openapi",
            sourceUrl: "https://api.acme-mail.example/openapi.json",
            contentSha256: "sha256-v1",
            entries: v1Entries,
            observedAt: weekAt(1),
          })
        );

        const second = yield* surfaces.send(
          id,
          new RecordSnapshot({
            kind: "openapi",
            sourceUrl: "https://api.acme-mail.example/openapi.json",
            contentSha256: "sha256-v2",
            entries: v2Entries,
            observedAt: weekAt(2),
          })
        );

        yield* platform.control.drain;
        yield* VendorWatchIndex.caughtUp(second);

        const beforeWipe = yield* memory.service.changes(
          {},
          { take: 20, after: undefined }
        );

        expect(beforeWipe.entries).toHaveLength(2);

        const authoritativeRows = yield* Ref.get(recordedLog);

        yield* memory.wipe;
        expect(
          (yield* memory.service.changes({}, { take: 20, after: undefined }))
            .entries
        ).toHaveLength(0);

        yield* memory.service.record(authoritativeRows);
        expect(
          (yield* memory.service.changes({}, { take: 20, after: undefined }))
            .entries
        ).toEqual(beforeWipe.entries);
      }).pipe(
        Effect.provide(world),
        Effect.provideService(Operator, { authenticated: true })
      );
    }).pipe(Effect.scoped)
);
