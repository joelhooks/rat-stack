export {
  ogAssets,
  renderOgEmojiDataUrl,
  renderOgSvg,
} from "../../../../packages/og/src/render.ts";

export const renderOgPng = (svg: string): Buffer => {
  throw new RangeError(`resvg refused a ${svg.length}-byte card`);
};
