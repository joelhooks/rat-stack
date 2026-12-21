import type * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";

import { InvalidVendorWatchInput } from "./invalid-vendor-watch-input.rejection.ts";
import { SurfaceId } from "./values.ts";
import type { VendorChangeEntry } from "./values.ts";
import { VendorWatchStore } from "./vendor-watch-store.ts";
import type { VendorWatchIndexRow } from "./vendor-watch-store.ts";

interface MemoryData {
  readonly rowsByPosition: ReadonlyMap<string, VendorWatchIndexRow>;
  readonly quarantined: readonly {
    readonly row: VendorWatchIndexRow;
    readonly reason: string;
  }[];
}

const emptyData: MemoryData = {
  rowsByPosition: new Map(),
  quarantined: [],
};

const positionKey = (row: VendorWatchIndexRow): string =>
  `${row.stream}:${String(row.seq)}`;

const paginate = <A>(
  items: readonly A[],
  page: Domain.Query.PageRequest
): Domain.Query.Page<A> => {
  const offset = page.after === undefined ? 0 : Math.trunc(Number(page.after));

  const safeOffset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;

  const limit = Math.min(200, Math.max(1, page.take));
  const entries = items.slice(safeOffset, safeOffset + limit);
  const nextOffset = safeOffset + entries.length;

  return {
    entries,
    cursor: nextOffset < items.length ? String(nextOffset) : null,
  };
};

const reduceChanges = (
  rows: readonly VendorWatchIndexRow[]
): readonly (typeof VendorChangeEntry.Type)[] => {
  const ordered = [...rows].toSorted((a, b) => a.seq - b.seq);
  const byChangeKey = new Map<string, typeof VendorChangeEntry.Type>();

  for (const row of ordered) {
    const { event } = row;

    if (Predicate.isTagged(event, "SurfaceChanged")) {
      const key = `${row.surfaceId}#${event.contentSha256}`;

      byChangeKey.set(key, {
        surfaceId: SurfaceId.make(row.surfaceId),
        kind: event.kind,
        sourceUrl: event.sourceUrl,
        previousSha256: event.previousSha256,
        contentSha256: event.contentSha256,
        diff: event.diff,
        decision: "pending",
        decisionReason: null,
        targetDesk: null,
        observedAt: event.observedAt,
      });
    } else if (Predicate.isTagged(event, "ChangeDecided")) {
      const key = `${row.surfaceId}#${event.contentSha256}`;
      const prior = byChangeKey.get(key);

      if (prior !== undefined) {
        byChangeKey.set(key, {
          ...prior,
          decision: event.decision,
          decisionReason: event.reason,
          targetDesk: event.targetDesk,
        });
      }
    }
  }

  return [...byChangeKey.values()].toSorted(
    (a, b) =>
      DateTime.toEpochMillis(b.observedAt) -
      DateTime.toEpochMillis(a.observedAt)
  );
};

export const makeVendorWatchMemory = Effect.gen(function* makeMemory() {
  const state = yield* Ref.make<MemoryData>(emptyData);

  const service = VendorWatchStore.of({
    record: Effect.fn("VendorWatchMemory.record")(function* record(rows) {
      const current = yield* Ref.get(state);
      const next = new Map(current.rowsByPosition);

      for (const row of rows) {
        const key = positionKey(row);
        const existing = next.get(key);

        if (existing !== undefined) {
          if (JSON.stringify(existing.event) !== JSON.stringify(row.event)) {
            return yield* new InvalidVendorWatchInput({
              cause: `Conflicting event at ${key}`,
            });
          }

          continue;
        }

        next.set(key, row);
      }

      return yield* Ref.set(state, { ...current, rowsByPosition: next });
    }),
    quarantine: Effect.fn("VendorWatchMemory.quarantine")(
      function* quarantine(row, reason) {
        yield* Ref.update(state, (current) => ({
          ...current,
          quarantined: [...current.quarantined, { row, reason }],
        }));
      }
    ),
    changes: Effect.fn("VendorWatchMemory.changes")(
      function* changes(input, page) {
        const current = yield* Ref.get(state);
        const all = reduceChanges([...current.rowsByPosition.values()]);

        const filtered =
          input.pendingOnly === true
            ? all.filter((entry) => entry.decision === "pending")
            : all;

        return paginate(filtered, page);
      }
    ),
  });

  const wipe = Ref.set(state, emptyData);

  return { service, wipe };
});

export const VendorWatchMemory = Layer.effect(
  VendorWatchStore,
  makeVendorWatchMemory.pipe(Effect.map((memory) => memory.service))
);
