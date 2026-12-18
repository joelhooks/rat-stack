import type { ApprovedOgArtwork } from "./types.ts";

export const batch1: readonly ApprovedOgArtwork[] = [
  {
    routePath: "/",
    assetId: "home",
    file: "home.png",
    url: new URL("../../assets/home.png", import.meta.url),
    caption:
      "A desktop computer with a stamped rat badge and a pink power switch.",
    sha256: "8d96db568d61a2b029db88c3b53fb7e14b449f57cf8c0864698117e2f4ce5091",
    briefDigest:
      "d7d03199d25ce99e991761900e664c3708fc0468bfe19e443c093c54105dae52",
  },
  {
    routePath: "/cartridges",
    assetId: "cartridges-catalog",
    file: "cartridges-catalog.png",
    url: new URL("../../assets/cartridges-catalog.png", import.meta.url),
    caption:
      "A rack holds four cartridges labeled events, flags, auth and crash beside a pink ejector.",
    sha256: "5be050561e19cc0506f8c64caec9f640c5956c7958ebe0e671f6d45d32aef227",
    briefDigest:
      "18fa716186e56d9e94741a6b6bf420dfc02614c3679b2039e244d3a9c7c22a27",
  },
  {
    routePath: "/systems",
    assetId: "systems",
    file: "systems.png",
    url: new URL("../../assets/systems.png", import.meta.url),
    caption:
      "A pink patch cable connects jacks 1 and 4 on a brushed metal patchbay.",
    sha256: "7cebfcae5f6d136eef997295509c8f6d5db268d91fe8fa8c580429ab28ac2e51",
    briefDigest:
      "89e58220c013ecf5f01087c0b4d765994f9506b941bf8d6dd480a1a90be3f152",
  },
  {
    routePath: "/lore",
    assetId: "lore",
    file: "lore.png",
    url: new URL("../../assets/lore.png", import.meta.url),
    caption: "A ring binder labeled lore with a pink index tab.",
    sha256: "18f7b6faa323478ef6ac33af57b99932211a4734be9cb600be09fa933287c0d8",
    briefDigest:
      "4a51a5677ffc45caf47e7b3277fbfc537b82dcd355d47011d23c318c8d4fc4af",
  },
  {
    routePath: "/skills",
    assetId: "skills",
    file: "skills.png",
    url: new URL("../../assets/skills.png", import.meta.url),
    caption:
      "A fitted tray holds hex keys and steel gauges, one with a pink collar.",
    sha256: "f9501b8411c791e1305237f2ac58dbc5595a9a64877689b73f0ffa6d1ef0a681",
    briefDigest:
      "cd9097a911f4688fa3634d04a5bb471de52b50e5941033b36bf31178f5c15b9c",
  },
  {
    routePath: "/community",
    assetId: "community",
    file: "community.png",
    url: new URL("../../assets/community.png", import.meta.url),
    caption:
      "Three pocket radios fan out, with a pink light on the front radio.",
    sha256: "415a90d68fe06afa8349ec9c9b43aae58beca3401c8b60a841a166a5960e8056",
    briefDigest:
      "93d88fb951f52639b9ba2d94cb6d04129fae2d5781b730949d68fc55d090621d",
  },
];
