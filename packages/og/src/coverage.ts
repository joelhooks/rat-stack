import { cardDigest, contextualAlt } from "./brief.ts";

export const ogImagePath = (route: string): `/${string}` =>
  `/og${route === "/" ? "/home" : route}.png`;

export type OgMetaContents = (
  attribute: "name" | "property",
  key: string
) => readonly string[];

export const ogMetadataProblems = (
  route: string,
  origin: string,
  bytes: Uint8Array,
  contents: OgMetaContents
) => {
  const [image] = contents("property", "og:image");
  const [alt] = contents("property", "og:image:alt");
  const prefix = `${origin}${ogImagePath(route)}?v=`;

  const expected = [
    ["property", "og:image:width", "1200"],
    ["property", "og:image:height", "630"],
    ["property", "og:image:type", "image/png"],
    ["name", "twitter:card", "summary_large_image"],
    ["name", "twitter:image", image],
    ["name", "twitter:image:alt", alt],
  ] as const;

  return [
    ...(!/^https?:\/\//u.test(origin) ||
    image === undefined ||
    image !== prefix + cardDigest(bytes) ||
    contents("property", "og:image").length !== 1
      ? ["og:image (absolute route image URL with ?v= hash)"]
      : []),
    ...(alt === undefined ||
    !contextualAlt(alt) ||
    contents("property", "og:image:alt").length !== 1
      ? ["og:image:alt (contextual text)"]
      : []),
    ...expected.flatMap(([attribute, key, value]) => {
      const values = contents(attribute, key);

      return values.length === 1 && values[0] === value ? [] : [key];
    }),
  ];
};

export const hasOgPngDimensions = (bytes: Uint8Array) => {
  if (bytes.byteLength < 33) {
    return false;
  }

  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  return (
    header.getUint32(0) === 0x89_50_4e_47 &&
    header.getUint32(4) === 0x0d_0a_1a_0a &&
    header.getUint32(8) === 13 &&
    header.getUint32(12) === 0x49_48_44_52 &&
    header.getUint32(16) === 1200 &&
    header.getUint32(20) === 630
  );
};
