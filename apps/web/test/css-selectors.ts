const leafRule = /(?<selector>[^;{}]+)\{(?<body>[^{}]+)\}/gu;

export const leafCssRules = (css: string) =>
  [...css.matchAll(leafRule)].map(([, selector = "", body = ""]) => ({
    selector: selector.trim(),
    declarations: body.split(";").map((declaration) => declaration.trim()),
  }));

const blockBoundary =
  /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{};]/gu;

export const rootCustomProperties = (css: string) => {
  const names = new Set<string>();
  const selectors: string[] = [];
  let start = 0;

  for (const { 0: token, index } of css.matchAll(blockBoundary)) {
    if (token !== "{" && token !== "}" && token !== ";") {
      continue;
    }

    const head = css
      .slice(start, index)
      .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
      .trim();

    start = index + 1;

    if (token === "{") {
      selectors.push(head);
      continue;
    }

    if (
      selectors.at(-1) === ":root" &&
      selectors.slice(0, -1).every((selector) => selector.startsWith("@layer "))
    ) {
      const name = /^(?<name>--[\w-]+)\s*:/u.exec(head)?.groups?.name;

      if (name !== undefined) {
        names.add(name);
      }
    }

    if (token === "}") {
      selectors.pop();
    }
  }

  return names;
};

const selectorHead = /(?<=^|[{};])(?<head>[^;{}]+)(?=\{)/gu;

const selectorClass =
  /(?<!\\)\.(?<token>(?:[\w-]|\\(?:[\da-f]{1,6}\s?|.))+)/giu;

const cssEscape = /\\(?:(?<hex>[\da-f]{1,6})\s?|(?<character>.)?)/giu;

export const styledClasses = (css: string) =>
  [...css.matchAll(selectorHead)].flatMap(([, head = ""]) =>
    [...head.matchAll(selectorClass)].map(([, token = ""]) =>
      token.replaceAll(
        cssEscape,
        (_, hex: string | undefined, character: string | undefined) =>
          hex === undefined
            ? (character ?? "")
            : String.fromCodePoint(Number.parseInt(hex, 16))
      )
    )
  );
