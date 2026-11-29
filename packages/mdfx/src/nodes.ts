import type { Blockquote, PhrasingContent, Root, RootContent } from "mdast";

import { diagnostic } from "./diagnostics.ts";
import type { MdfxDiagnostic } from "./diagnostics.ts";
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

export const partialMdfxDocument = Symbol("PartialMdfxDocument");

interface DocumentTree {
  readonly frontmatter: MdfxFrontmatter;
  readonly root: Root;
}

export interface MdfxDocument extends DocumentTree {
  readonly [partialMdfxDocument]?: never;
}

export interface PartialMdfxDocument extends DocumentTree {
  readonly [partialMdfxDocument]: true;
}

declare module "mdast" {
  interface BlockContentMap {
    mdfxCallout: MdfxCallout;
    mdfxComponent: MdfxComponent;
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

export const startsWithAlertLabel = (value: string) => {
  const label = /^\[!(?<tone>[A-Z]+)\][\t ]*$/u.exec(value)?.groups?.tone;

  return label !== undefined && tones.has(label);
};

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

type AlertLocation = NonNullable<Blockquote["position"]>["start"];

type BadAlert = (position: AlertLocation) => void;

const reportNearMiss = (
  marker: PhrasingContent,
  source: string,
  onBadAlert: BadAlert
): void => {
  const start = marker.position?.start;

  if (start && source.startsWith("[!", start.offset)) {
    onBadAlert(start);
  }
};

const alert = (
  node: Blockquote,
  source: string,
  onBadAlert: BadAlert
): Blockquote | MdfxCallout => {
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
  const [next] = tail;

  if (
    !match ||
    !tone ||
    (match.groups?.newline === "" && onSameLine(marker, next))
  ) {
    reportNearMiss(marker, source, onBadAlert);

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

const rewriteAlerts = (
  children: RootContent[],
  source: string,
  onBadAlert: Parameters<typeof alert>[2]
): void => {
  for (const [index, child] of children.entries()) {
    if ("children" in child) {
      rewriteAlerts(child.children, source, onBadAlert);
    }

    if (child.type === "blockquote") {
      children[index] = alert(child, source, onBadAlert);
    }
  }
};

export const convertAlerts = (
  children: RootContent[],
  source: string,
  sourcePath: string
) => {
  const diagnostics: MdfxDiagnostic[] = [];
  rewriteAlerts(children, source, (position) => {
    diagnostics.push(
      diagnostic(
        "BadAlert",
        sourcePath,
        position,
        "Invalid alert marker",
        "The marker needs a known uppercase tone on its own quote line",
        "use `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, or `[!CAUTION]`, or escape the opening bracket"
      )
    );
  });

  return diagnostics;
};
