import { batch1 } from "./batch-1.ts";
import { batch2 } from "./batch-2.ts";
import { batch3 } from "./batch-3.ts";
import { batch4 } from "./batch-4.ts";
import { cartridgeArtwork } from "./cartridges.ts";
import type { ApprovedOgArtwork } from "./types.ts";

export type { ApprovedOgArtwork } from "./types.ts";

export const approvedOgArtworks: readonly ApprovedOgArtwork[] = [
  cartridgeArtwork,
  ...batch1,
  ...batch2,
  ...batch3,
  ...batch4,
];

export const ogArtworkByRoute: ReadonlyMap<string, ApprovedOgArtwork> = new Map(
  approvedOgArtworks.map((artwork) => [artwork.routePath, artwork])
);
