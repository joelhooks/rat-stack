import type { ApprovedOgArtwork } from "./types.ts";

export const cartridgeArtwork: ApprovedOgArtwork = {
  routePath: "/lore/cartridges",
  assetId: "cartridges",
  file: "cartridges.png",
  url: new URL("../../assets/cartridges.png", import.meta.url),
  caption: "Three removable cartridges labeled database, auth and flags.",
  sha256: "31854ec423a793d5e030ea395bbbd5f00dc671a43f8cad11b74c73d4957c6c03",
  briefDigest:
    "3631bb9d341ceb3a2a3832bf60d08a535ab04151a41cd6dbe0f7ff5a69c19370",
};
