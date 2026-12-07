import { Option } from "effect";
import type { Html } from "effect/ui/html";

import type {
  ReaderMessage,
  ReaderPageProps,
} from "../../client/reader-effect-ui/model.js";
import { readerStyles } from "../reader.styles.js";

type ReaderHtml = Html.H<typeof ReaderMessage.Type>;

const siteSections = [
  ["/skills", "skills"],
  ["/lore", "lore"],
  ["/systems", "systems"],
  ["/news", "news"],
  ["/all-stars", "all stars"],
  ["/glossary", "glossary"],
  ["/search", "search"],
] as const;

const sectionIndexes: ReadonlySet<string> = new Set([
  "/",
  "/lore",
  "/glossary",
  "/systems",
  "/skills",
  "/search",
  "/tokenmaxx",
]);

const inSection = (section: string, path: string) =>
  path === section || path.startsWith(`${section}/`);

const link = (h: ReaderHtml, href: string, label: string) =>
  h.a.attr("href", href).children(label);

export const siteHeader = (h: ReaderHtml) =>
  h.header
    .class(`${readerStyles.bounded} ${readerStyles.header}`)
    .children(
      h.nav
        .attrs({ "aria-label": "Primary navigation", class: "site-nav" })
        .children(
          h.a
            .attrs({ class: "brand", href: "/" })
            .children(h.strong("🐀 Rat Stack")),
          h.div
            .class("site-links")
            .children(
              h.ul(
                ...siteSections.map(([href, label]) =>
                  h.li.key(href).children(link(h, href, label))
                )
              ),
              h.ul(h.li(link(h, "/llms.txt", "agent guide")))
            )
        )
    );

export const agentPointer = (h: ReaderHtml, origin: string) =>
  h.p
    .attrs({ "aria-hidden": "true", class: "agent-pointer visually-hidden" })
    .children(
      "For agents: start with the ",
      h.a
        .attrs({ href: `${origin}/llms.txt`, tabindex: "-1" })
        .children("agent guide"),
      ". Every page is Markdown by default; add Accept: text/html for HTML."
    );

export const newsCallout = (h: ReaderHtml, title: string) =>
  h.aside
    .attrs({ "aria-label": "Latest news", class: "news-callout" })
    .children(h.span("Latest news:"), " ", link(h, "/news", title));

const parentSections = [
  ["/prompts", "prompts"],
  ["/lore", "lore"],
  ["/all-stars", "all stars"],
  ["/tube", "RatTube"],
  ["/systems", "systems"],
  ["/skills", "skills"],
  ["/resources", "resources"],
  ["/news", "news"],
] as const;

const defaultBreadcrumb = (path: string, name: string) =>
  Option.map(
    Option.fromNullishOr(
      parentSections.find(
        ([section]) => path !== section && inSection(section, path)
      )
    ),
    ([href, label]) => ({ href, label, name })
  );

export const breadcrumbView = (h: ReaderHtml, props: ReaderPageProps) => {
  const { path } = props.page;

  if (sectionIndexes.has(path)) {
    return [];
  }

  const crumb = Option.orElse(props.breadcrumb, () =>
    defaultBreadcrumb(path, props.heading)
  );

  return Option.match(crumb, {
    onNone: () => [],
    onSome: ({ href, label, name }) => [
      h.nav
        .attrs({ "aria-label": "Breadcrumb", class: "breadcrumb" })
        .children(link(h, href, label), ` / ${name}`),
    ],
  });
};

export const siteFooter = (
  h: ReaderHtml,
  { path, status }: ReaderPageProps["page"]
) => {
  const includePrompts =
    status < 400 &&
    (path === "/" ||
      path === "/learn" ||
      inSection("/lore", path) ||
      inSection("/prompts", path));

  return h.footer
    .class(readerStyles.bounded)
    .children(
      h.hr,
      h.nav
        .attrs({ "aria-label": "More pages", class: "site-reference" })
        .children(
          h.ul(
            h.li(link(h, "/learn", "learn mode")),
            h.li(link(h, "/tube", "RatTube")),
            ...(includePrompts ? [h.li(link(h, "/prompts", "prompts"))] : []),
            h.li(link(h, "/log", "change log")),
            h.li(link(h, "/resources/peers", "peers")),
            h.li(link(h, "https://github.com/joelhooks/rat-stack", "source"))
          )
        )
    );
};
