import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface StoredWallRow {
  readonly requestId: string;
  readonly entry: string;
  readonly digest: string;
}

export class SwagWallStore extends Context.Service<
  SwagWallStore,
  {
    readonly put: (row: StoredWallRow) => Effect.Effect<void>;
    readonly remove: (requestIds: readonly string[]) => Effect.Effect<void>;
    readonly list: () => Effect.Effect<readonly StoredWallRow[]>;
  }
>()("@rat-stack/swag/Wall/SwagWallStore") {}
