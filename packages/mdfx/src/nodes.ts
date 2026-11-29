import type { Blockquote, PhrasingContent, Root, RootContent } from "mdast";

import type { MdfxFrontmatter } from "./source.ts";

export type MdfxTone = "note" | "tip" | "important" | "warning" | "caution";

export interface MdfxCallout {
  readonly type: "mdfxCallout";
  readonly tone: MdfxTone;
  readonly children: Blockquote["children"];
  position?: Blockquote["position"];
}

export interface MdfxComponent<Props = unknown> {
  readonly type: "mdfxComponent";
  readonly name: string;
  readonly props: Props;
  readonly children: RootContent[];
  readonly data: {
    readonly attributes: Readonly<Record<string, string>>;
    readonly selfClosing: boolean;
    readonly text?: string;
  };
  position?: Root["position"];
}

export interface MdfxDocument {
  readonly frontmatter: MdfxFrontmatter;
  readonly root: Root;
}

declare module "mdast" {
  interface BlockContentMap {
    mdfxCallout: MdfxCallout;
  }

  interface RootContentMap {
    mdfxCallout: MdfxCallout;
    mdfxComponent: MdfxComponent;
  }
}

const tones = new Map<string, MdfxTone>([
  ["NOTE", "note"],
  ["TIP", "tip"],
  ["IMPORTANT", "important"],
  ["WARNING", "warning"],
  ["CAUTION", "caution"],
]);

const markerAt = (value: string, source: string, offset: number) =>
  source.startsWith("[!", offset)
    ? /^\[!(?<tone>[A-Z]+)\][\t ]*(?<newline>\r\n|[\n\r]|$)/u.exec(value)
    : null;

const onSameLine = (
  first: PhrasingContent,
  next: PhrasingContent | undefined
): boolean =>
  next !== undefined &&
  next.type !== "break" &&
  next.position?.start.line === first.position?.end.line;

const alert = (node: Blockquote, source: string): Blockquote | MdfxCallout => {
  const [paragraph, ...rest] = node.children;

  if (paragraph?.type !== "paragraph") {
    return node;
  }

  const [marker, ...tail] = paragraph.children;

  if (marker?.type !== "text") {
    return node;
  }

  const match = markerAt(
    marker.value,
    source,
    marker.position?.start.offset ?? source.length
  );

  const tone = tones.get(match?.groups?.tone ?? "");

  if (!match || !tone) {
    return node;
  }

  const [next] = tail;

  if (match.groups?.newline === "" && onSameLine(marker, next)) {
    return node;
  }

  const value = marker.value.slice(match[0].length);

  const afterMarker = next?.type === "break" ? tail.slice(1) : tail;
  const body = value ? [{ ...marker, value }, ...tail] : afterMarker;

  return {
    children:
      body.length === 0 ? rest : [{ ...paragraph, children: body }, ...rest],
    position: node.position,
    tone,
    type: "mdfxCallout",
  };
};

export const convertAlerts = (
  children: RootContent[],
  source: string
): void => {
  for (const [index, child] of children.entries()) {
    if ("children" in child) {
      convertAlerts(child.children, source);
    }

    if (child.type === "blockquote") {
      children[index] = alert(child, source);
    }
  }
};
