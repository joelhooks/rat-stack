const markup =
  /<!--[\s\S]*?-->|<(?<raw>script|style|textarea|title)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>(?<body>[\s\S]*?)<\/\k<raw>\s*>|<(?<closing>\/)?(?<tag>[a-z][\w:-]*)(?<attributes>(?:[^"'<>]|"[^"]*"|'[^']*')*)>/giu;

const attribute =
  /(?:^|\s)(?<name>[^\s=/'"<>]+)(?:\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)'|(?<bare>[^\s"'=<>]+)))?/gu;

const voidTags = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const htmlEntities = new Map([
  ["amp", "&"],
  ["quot", '"'],
  ["apos", "'"],
  ["lt", "<"],
  ["gt", ">"],
]);

const decode = (value: string) =>
  value.includes("&")
    ? value.replaceAll(
        /&(?<entity>#x[\da-f]+|#\d+|amp|quot|apos|lt|gt);/giu,
        (raw, entity: string) => {
          if (!entity.startsWith("#")) {
            return htmlEntities.get(entity) ?? raw;
          }

          const code = entity.toLowerCase().startsWith("#x")
            ? Number.parseInt(entity.slice(2), 16)
            : Number(entity.slice(1));

          return code > 0 && code <= 0x10_ff_ff
            ? String.fromCodePoint(code)
            : "\uFFFD";
        }
      )
    : value;

const shikiMarkers = new Set([
  "catppuccin-latte",
  "catppuccin-mocha",
  "shiki-themes",
]);

const isNonStylingMarker = (
  token: string,
  tag: string,
  classes: readonly string[],
  parents: readonly string[]
) => {
  if (shikiMarkers.has(token)) {
    return tag === "pre" && classes.includes("shiki");
  }

  if (token === "copy-label") {
    return tag === "span" && parents.includes("button.copy");
  }

  if (token === "line") {
    const pre = parents.indexOf("pre");

    return tag === "span" && pre !== -1 && parents.lastIndexOf("code") > pre;
  }

  if (token === "unlinked-mentions") {
    return tag === "section" && classes.includes("bibliography");
  }

  return (
    token.startsWith("language-") &&
    tag === "code" &&
    parents.at(-1) === "pre" &&
    classes[0]?.startsWith("language-") === true
  );
};

const styleAttributes = (attributes: string) => {
  let classes: readonly string[] = [];
  let href: string | undefined;
  let rel: string | undefined;

  for (const { groups } of attributes.matchAll(attribute)) {
    const { name, double, single, bare } = groups ?? {};
    const value = double ?? single ?? bare ?? "";
    const key = name?.toLowerCase();

    if (key === "class") {
      classes = decode(value).split(/[\t\n\f\r ]+/u);
    } else if (key === "href") {
      href = value;
    } else if (key === "rel") {
      rel = value.toLowerCase();
    }
  }

  const stylesheet =
    rel === "stylesheet" && href?.startsWith("/") === true
      ? decode(href).slice(1)
      : undefined;

  return { classes, stylesheet };
};

const closingIndex = (tag: string, parents: readonly string[]) =>
  tag === "button"
    ? Math.max(parents.lastIndexOf(tag), parents.lastIndexOf("button.copy"))
    : parents.lastIndexOf(tag);

export const prerenderStyles = (html: string) => {
  const sheets = new Set<string>();
  const inline = new Set<string>();
  const styled = new Set<string>();
  const parents: string[] = [];

  for (const { groups } of html.matchAll(markup)) {
    const { attributes = "", raw, body, tag, closing } = groups ?? {};

    if (raw?.toLowerCase() === "style" && body !== undefined) {
      inline.add(body);
    }

    if (tag === undefined) {
      continue;
    }

    const name = tag.toLowerCase();

    if (closing !== undefined) {
      const index = closingIndex(name, parents);

      if (index !== -1) {
        parents.length = index;
      }

      continue;
    }

    const { classes, stylesheet } = styleAttributes(attributes);

    if (name === "link" && stylesheet !== undefined) {
      sheets.add(stylesheet);
    }

    for (const token of classes) {
      if (
        token !== "" &&
        !styled.has(token) &&
        !isNonStylingMarker(token, name, classes, parents)
      ) {
        styled.add(token);
      }
    }

    if (!voidTags.has(name)) {
      parents.push(
        name === "button" && classes.includes("copy") ? "button.copy" : name
      );
    }
  }

  return {
    sheets: [...sheets].toSorted(),
    inline: [...inline].toSorted(),
    styled,
  };
};
