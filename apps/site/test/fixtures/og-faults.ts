import {
  renderOgPng as realPng,
  renderOgSvg as realSvg,
} from "../../../../packages/og/src/render.ts";
import type { OgPage } from "../../../../packages/og/src/render.ts";

export { ogAssets, renderMarks } from "../../../../packages/og/src/render.ts";

const pngThrowsMarker = "<svg data-png-throws/>";

export const renderOgSvg = (
  page: OgPage,
  displayFont: Buffer,
  regularFont: Buffer,
  boldFont: Buffer,
  marks: { light: string; dark: string }
) => {
  if (page.title === "svg-rejects") {
    return Promise.reject(
      new TypeError(`satori refused the card for ${page.routePath}`)
    );
  }

  if (page.title === "png-throws") {
    return Promise.resolve(pngThrowsMarker);
  }

  return realSvg(page, displayFont, regularFont, boldFont, marks);
};

export const renderOgPng = (svg: string) => {
  if (svg === pngThrowsMarker) {
    throw new RangeError(`resvg refused a ${svg.length}-byte card`);
  }

  return realPng(svg);
};
