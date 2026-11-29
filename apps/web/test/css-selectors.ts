const leafRule = /(?<selector>[^;{}]+)\{(?<body>[^{}]+)\}/gu;

export const leafCssRules = (css: string) =>
  [...css.matchAll(leafRule)].map(([, selector = "", body = ""]) => ({
    selector: selector.trim(),
    declarations: body.split(";").map((declaration) => declaration.trim()),
  }));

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
