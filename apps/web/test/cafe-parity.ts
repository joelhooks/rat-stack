export const parseCafeHtml = (html: string) =>
  new DOMParser().parseFromString(html, "text/html");

export const cafeText = (element: Element) =>
  (element.textContent ?? "").replaceAll(/\s+/gu, " ").trim();

const sharedClasses = new Set(["agent-pointer visually-hidden", "breadcrumb"]);

const cafeAttributes = (
  root: ParentNode,
  selector: string,
  attributes: readonly string[]
) =>
  [...root.querySelectorAll(selector)].flatMap((element) => {
    const values = attributes.flatMap((name) => {
      const value = element.getAttribute(name);

      return value === null || (name === "class" && !sharedClasses.has(value))
        ? []
        : [`${name}=${value}`];
    });

    return values.length > 0 || element.matches("details")
      ? [[element.localName, ...values]]
      : [];
  });

export const cafeParity = (document: Document, listSelector: string) => ({
  text: [...document.querySelectorAll("header, main, footer")].map(cafeText),
  rows: [...document.querySelectorAll(listSelector)].map(cafeText),
  attributes: cafeAttributes(
    document,
    "main :is([class], a, abbr, button, img, time, details, [role=status])",
    [
      "class",
      "href",
      "rel",
      "title",
      "type",
      "aria-label",
      "aria-pressed",
      "aria-live",
      "src",
      "alt",
      "width",
      "height",
      "loading",
      "datetime",
      "open",
    ]
  ),
});
