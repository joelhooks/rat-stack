import { Option } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type {
  ReaderMessage,
  ReaderPageProps,
  ReaderState,
} from "../../client/reader-effect-ui/model.js";
import { ReaderNode } from "../../client/reader-node.js";
import type { ReaderNodeValue } from "../../client/reader-node.js";
import { readerStyles } from "../reader.styles.js";
import {
  agentPointer,
  breadcrumbView,
  newsCallout,
  siteFooter,
  siteHeader,
} from "./chrome.js";
import { copyControl } from "./copy.js";
import { bibliographyView, referencesView } from "./references.js";

type ReaderHtml = Html.H<typeof ReaderMessage.Type>;

type ReaderInput = View.Input<typeof ReaderMessage.Type>;

const renderNode = (
  h: ReaderHtml,
  node: ReaderNodeValue,
  props: ReaderPageProps,
  model: ReaderState
): ReaderInput =>
  ReaderNode.$match(node, {
    CopyPrompt: ({ id, primary }) => copyControl(h, props, model, id, primary),
    Element: ({ attributes, children, tag }) =>
      h
        .el(tag)
        .attrs(
          Object.fromEntries(attributes.map(({ name, value }) => [name, value]))
        )
        .children(
          ...children.map((child) => renderNode(h, child, props, model))
        ),
    Text: ({ value }) => value,
  });

export type ReaderSlot = (h: ReaderHtml, props: ReaderPageProps) => ReaderInput;

export const view = (
  h: ReaderHtml,
  props: ReaderPageProps,
  model: ReaderState,
  slot: ReaderSlot | undefined
) =>
  h.div.class(readerStyles.shell).children(
    siteHeader(h, props.showAgentGuide),
    h.main.attr("data-path", props.page.path).children(
      props.showAgentGuide ? agentPointer(h, props.origin) : undefined,
      ...Option.match(props.newsTitle, {
        onNone: () => [],
        onSome: (title) => [newsCallout(h, title)],
      }),
      ...breadcrumbView(h, props),
      ...props.nodes.map((node) => renderNode(h, node, props, model)),
      slot?.(h, props),
      ...bibliographyView(h, props.bibliography),
      ...referencesView(h, props, (node) => renderNode(h, node, props, model))
    ),
    siteFooter(h, props.page)
  );
