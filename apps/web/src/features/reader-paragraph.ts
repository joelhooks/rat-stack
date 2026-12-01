import { ReaderInline } from "../client/reader-document.js";
import type { ReaderInlineValue } from "../client/reader-document.js";

const inlineText = (inline: ReaderInlineValue): string =>
  ReaderInline.$match(inline, {
    Code: ({ value }) => value,
    Emphasis: ({ content }) => content.map(inlineText).join(""),
    Link: ({ value }) => value,
    Strong: ({ content }) => content.map(inlineText).join(""),
    Text: ({ value }) => value,
  });

export const readerParagraphAnchor = (
  tag: "p" | "li",
  content: readonly ReaderInlineValue[],
  anchors: readonly { readonly id: string; readonly text: string }[]
) => {
  const text = content
    .map(inlineText)
    .join("")
    .normalize("NFC")
    .replaceAll(/\s+/gu, " ")
    .trim();

  return anchors.find(
    (anchor) => anchor.id.startsWith(`${tag}-`) && anchor.text === text
  )?.id;
};
