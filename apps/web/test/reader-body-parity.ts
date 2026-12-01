import { ReaderNode } from "../src/client/reader-node.js";
import type { ReaderNodeValue } from "../src/client/reader-node.js";

export const readerCopyIds = (
  nodes: readonly ReaderNodeValue[]
): readonly string[] =>
  nodes.flatMap(
    ReaderNode.$match({
      CopyPrompt: ({ id }) => [id],
      Element: ({ children }) => readerCopyIds(children),
      Text: () => [],
    })
  );

const normalize = (value: string) => value.replaceAll(/\s+/gu, " ").trim();

const content = (node: ReaderNodeValue): string =>
  ReaderNode.$match(node, {
    CopyPrompt: () => "",
    Element: ({ children }) => children.map(content).join(""),
    Text: ({ value }) => value,
  });

const requirements = (
  nodes: readonly ReaderNodeValue[]
): readonly {
  readonly href?: string;
  readonly selector: string;
  readonly text: string;
}[] =>
  nodes.flatMap((node) => {
    if (!ReaderNode.$is("Element")(node)) {
      return [];
    }

    const text = normalize(content(node));
    const href = node.attributes.find(({ name }) => name === "href")?.value;

    const snippet =
      node.tag === "figure" &&
      node.attributes.some(
        ({ name, value }) =>
          name === "class" && value.split(/\s+/u).includes("code-snippet")
      );

    const children = requirements(node.children);

    if (href !== undefined && node.tag === "a") {
      return [{ href, selector: "a", text }, ...children];
    }

    if (text !== "" && (snippet || /^(?:h[1-6]|p|pre)$/u.test(node.tag))) {
      return [
        { selector: snippet ? "figure.code-snippet" : node.tag, text },
        ...children,
      ];
    }

    return children;
  });

export const missingReaderBody = (
  main: Element,
  nodes: readonly ReaderNodeValue[]
) => {
  const present = new Map<string, Map<string, number>>();

  for (const selector of [
    "a",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "p",
    "pre",
    "figure.code-snippet",
  ]) {
    const counts = new Map<string, number>();

    for (const node of main.querySelectorAll(selector)) {
      const key = JSON.stringify([
        node.getAttribute("href"),
        normalize(node.textContent),
      ]);

      counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    present.set(selector, counts);
  }

  return requirements(nodes).filter(({ href, selector, text }) => {
    const key = JSON.stringify([href ?? null, text]);
    const counts = present.get(selector);
    const count = counts?.get(key) ?? 0;

    if (count === 0) {
      return true;
    }

    counts?.set(key, count - 1);

    return false;
  });
};
