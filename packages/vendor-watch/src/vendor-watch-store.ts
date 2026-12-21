import type * as Domain from "@alchemy.run/domain";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";

import type { ChangeDecided } from "./change-decided.event.ts";
import type { InvalidVendorWatchInput } from "./invalid-vendor-watch-input.rejection.ts";
import type { SurfaceChanged } from "./surface-changed.event.ts";
import type { VendorChangeEntry } from "./values.ts";
import type { VendorWatchUnavailable } from "./vendor-watch-unavailable.rejection.ts";

export type VendorWatchEvent = SurfaceChanged | ChangeDecided;

export interface VendorWatchIndexRow {
  readonly surfaceId: string;
  readonly stream: string;
  readonly seq: number;
  readonly recordedAt: DateTime.Utc;
  readonly event: VendorWatchEvent;
}

export interface VendorWatchStoreService {
  readonly record: (
    rows: readonly VendorWatchIndexRow[]
  ) => Effect.Effect<void, VendorWatchUnavailable | InvalidVendorWatchInput>;
  readonly quarantine: (
    row: VendorWatchIndexRow,
    reason: string
  ) => Effect.Effect<void, VendorWatchUnavailable>;
  readonly changes: (
    input: { readonly pendingOnly?: boolean | undefined },
    page: Domain.Query.PageRequest
  ) => Effect.Effect<
    Domain.Query.Page<typeof VendorChangeEntry.Type>,
    VendorWatchUnavailable | InvalidVendorWatchInput
  >;
}

export class VendorWatchStore extends Context.Service<
  VendorWatchStore,
  VendorWatchStoreService
>()("@rat-stack/vendor-watch/vendor-watch-store/VendorWatchStore") {}
