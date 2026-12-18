import { batch4 } from "./batch-4.ts";
import { cartridges } from "./cartridges.ts";
import type { ApprovedOgArtwork } from "./types.ts";

export type { ApprovedOgArtwork } from "./types.ts";

export const approvedOgArtworks: readonly ApprovedOgArtwork[] = [
  cartridges,
  ...batch4,
];

export const ogArtworkByRoute: ReadonlyMap<string, ApprovedOgArtwork> = new Map(
  approvedOgArtworks.map((artwork) => [artwork.routePath, artwork])
);
