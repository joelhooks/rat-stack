import { batch2 } from "./batch-2.ts";
import { cartridges } from "./cartridges.ts";
import type { ApprovedOgArtwork } from "./types.ts";

export type { ApprovedOgArtwork } from "./types.ts";

export const approvedOgArtworks: readonly ApprovedOgArtwork[] = [
  cartridges,
  ...batch2,
];

export const ogArtworkByRoute = new Map(
  approvedOgArtworks.map((artwork) => [artwork.routePath, artwork])
);
