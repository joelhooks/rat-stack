import type { AssetReadError } from "@rat-stack/core/contracts";
import { Context } from "effect";
import type { Effect } from "effect";

export const workshopAssets = {
  data: ["/_content/workshop.json", "/_content/tokenmaxx-help.json"],
  images: [],
  pages: [],
} as const;

export class WorkshopAssets extends Context.Service<
  WorkshopAssets,
  {
    readonly read: (path: string) => Effect.Effect<Uint8Array, AssetReadError>;
  }
>()("@rat-stack/workshop/workshop-assets/WorkshopAssets") {}
