import {
  backlinkContext as sharedBacklinkContext,
  buildBacklinkIndex as sharedBuildBacklinkIndex,
} from "@rat-stack/lore/wiki-compiler";
import type { BacklinkPage } from "@rat-stack/lore/wiki-compiler";

export { backlinksFor } from "@rat-stack/lore/wiki-compiler";

export type {
  BacklinkPage,
  BacklinkReference,
} from "@rat-stack/lore/wiki-compiler";

const origin = "https://ratstack.sh";

export const backlinkContext = (html: string, target: string) =>
  sharedBacklinkContext(html, target, origin);

export const buildBacklinkIndex = (
  pages: readonly BacklinkPage[],
  links: readonly { readonly from: string; readonly to: string }[]
) => sharedBuildBacklinkIndex(pages, links, origin);
