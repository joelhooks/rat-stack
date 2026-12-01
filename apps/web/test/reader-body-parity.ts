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

const bodyTags = /^(?:a|h[1-6]|p|pre)$/u;

export const bodySelector = (tag: string, classes = "") => {
  if (tag === "figure" && classes.split(/\s+/u).includes("code-snippet")) {
    return "figure.code-snippet";
  }

  return bodyTags.test(tag) ? tag : undefined;
};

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

    const selector = bodySelector(
      node.tag,
      node.attributes.find(({ name }) => name === "class")?.value
    );

    const children = requirements(node.children);

    if (selector === undefined) {
      return children;
    }

    const text = normalize(content(node));

    if (selector === "a") {
      const href = node.attributes.find(({ name }) => name === "href")?.value;

      return href === undefined
        ? children
        : [{ href, selector, text }, ...children];
    }

    return text === "" ? children : [{ selector, text }, ...children];
  });

const bodyKey = (selector: string, href: string | null, text: string) =>
  JSON.stringify([selector, href, normalize(text)]);

export const missingReaderContent = (
  observed: Iterable<{
    readonly selector: string;
    readonly href: string | null;
    readonly text: string;
  }>,
  nodes: readonly ReaderNodeValue[]
) => {
  const present = new Map<string, number>();

  for (const { selector, href, text } of observed) {
    const key = bodyKey(selector, href, text);
    present.set(key, (present.get(key) ?? 0) + 1);
  }

  return requirements(nodes).filter(({ href, selector, text }) => {
    const key = bodyKey(selector, href ?? null, text);
    const count = present.get(key) ?? 0;

    if (count === 0) {
      return true;
    }

    present.set(key, count - 1);

    return false;
  });
};

export const missingReaderBody = (
  main: Element,
  nodes: readonly ReaderNodeValue[]
) =>
  missingReaderContent(
    [
      ...main.querySelectorAll("a,h1,h2,h3,h4,h5,h6,p,pre,figure.code-snippet"),
    ].map((node) => ({
      href: node.getAttribute("href"),
      selector:
        node.localName === "figure" ? "figure.code-snippet" : node.localName,
      text: node.textContent,
    })),
    nodes
  );
