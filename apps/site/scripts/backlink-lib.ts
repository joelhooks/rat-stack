import {
  backlinkRoute,
  backlinkContext as sharedBacklinkContext,
  buildBacklinkIndex as sharedBuildBacklinkIndex,
} from "@rat-stack/lore/wiki-compiler";
import type {
  BacklinkPage,
  BacklinkReference,
} from "@rat-stack/lore/wiki-compiler";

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

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const skippedCountTags = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "nav",
  "table",
  "code",
  "pre",
  "script",
  "style",
]);

export const addInboundCounts = (
  html: string,
  route: string,
  index: ReadonlyMap<string, readonly BacklinkReference[]>
) => {
  const skipped: string[] = [];

  return html.replaceAll(
    /<section\b[^>]*class="[^"]*\bbibliography\b[^"]*"[^>]*>[\s\S]*?<\/section>|<a\b[^>]*>[\s\S]*?<\/a>|<\/?[a-z][^>]*>/giu,
    (token) => {
      const tag = /^<(?<closing>\/)?(?<name>[a-z][\w-]*)/iu.exec(token);
      const name = tag?.groups?.name?.toLowerCase() ?? "";

      if (skippedCountTags.has(name)) {
        if (tag?.groups?.closing === undefined) {
          skipped.push(name);
        } else if (skipped.at(-1) === name) {
          skipped.pop();
        }
      }

      if (name !== "a" || skipped.length > 0) {
        return token;
      }

      const href = /\bhref="(?<href>[^"]+)"/u.exec(token)?.groups?.href ?? "";
      const target = backlinkRoute(href, origin);
      const count = index.get(target)?.length ?? 0;

      if (
        target === route ||
        !/^\/(?:lore|systems|skills)\//u.test(target) ||
        count < 2
      ) {
        return token;
      }

      return `${token}<sup class="inbound-count"><a href="${escapeHtml(target)}#linked-from" aria-label="${count} pages link here">${count}</a></sup>`;
    }
  );
};
