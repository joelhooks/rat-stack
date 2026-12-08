import { Schema } from "effect";

import {
  createComponentRegistry,
  renderSvxMarkdown,
} from "./component-registry.ts";
import type { ComponentDefinition } from "./component-registry.ts";
import { parseContentMarkdown } from "./svx-ast.ts";

export const PeerTier = Schema.Literals(["S", "A", "B", "C", "D", "E", "F"]);

export const PeerVersions = Schema.Struct({
  alchemy: Schema.String,
  effect: Schema.String,
  xstate: Schema.String,
  xstateEffect: Schema.String,
});

export const PeerRow = Schema.Struct({
  branch: Schema.String,
  checked: Schema.String,
  commit: Schema.String,
  firstSeen: Schema.String,
  reason: Schema.String,
  repo: Schema.String,
  sources: Schema.Array(
    Schema.Struct({ label: Schema.String, path: Schema.String })
  ),
  studied: Schema.String,
  tier: PeerTier,
  versions: PeerVersions,
});

export const PeerRows = Schema.Array(PeerRow);

type Peer = typeof PeerRow.Type;

type Pins = typeof PeerVersions.Type;

const tierOrder = ["S", "A", "B", "C", "D", "E", "F"];

export const partitionPeers = (peers: readonly Peer[]) => {
  const sorted = peers.toSorted(
    (left, right) =>
      tierOrder.indexOf(left.tier) - tierOrder.indexOf(right.tier) ||
      left.repo.localeCompare(right.repo)
  );

  return {
    alsoSeen: sorted.filter((peer) => tierOrder.indexOf(peer.tier) > 2),
    tailing: sorted.filter((peer) => tierOrder.indexOf(peer.tier) <= 2),
  };
};

const Manifest = Schema.Struct({
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const manifestPin = (text: string, name: string) => {
  const manifest = Schema.decodeSync(Schema.fromJsonString(Manifest))(text);

  return Schema.decodeUnknownSync(Schema.String)(
    manifest.dependencies?.[name] ?? manifest.devDependencies?.[name]
  );
};

export const peerPins = (root: string, infra: string, core: string): Pins => ({
  alchemy: manifestPin(infra, "alchemy"),
  effect: manifestPin(root, "effect"),
  xstate: manifestPin(core, "xstate"),
  xstateEffect: manifestPin(core, "@xstate/effect"),
});

export const stackPins = (root: string, infra: string, core: string) => {
  const pins = peerPins(root, infra, core);

  return [
    { name: "effect", version: pins.effect },
    { name: "alchemy", version: pins.alchemy },
    { name: "xstate", version: pins.xstate },
    { name: "@xstate/effect", version: pins.xstateEffect },
    { name: "typescript", version: manifestPin(root, "typescript") },
    { name: "vitest", version: manifestPin(root, "vitest") },
  ];
};

const cell = (value: string) =>
  value.replaceAll("|", "&#124;").replaceAll("\n", " ");

const versionCell = (value: string, pin: string) => {
  if (value === "—") {
    return value;
  }

  const versions = value.match(/\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?/gu) ?? [];

  const matches =
    versions.length > 0 && versions.every((version) => version === pin);

  return `${cell(value)} ${matches ? "=" : "≠"}`;
};

const footnoteNumber = (number: number) =>
  String(number).replaceAll(
    /\d/gu,
    (digit) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(digit)] ?? digit
  );

const peerList = (peers: readonly Peer[], pins: Pins) => {
  const notes: string[] = [];

  const annotatedVersion = (value: string, pin: string) => {
    const markers: string[] = [];

    const plain = value.replaceAll(
      /\s*\((?<note>[^)]+)\)/gu,
      (_match, note: string) => {
        if (!notes.includes(note)) {
          notes.push(note);
        }

        markers.push(footnoteNumber(notes.indexOf(note) + 1));

        return "";
      }
    );

    const compared = versionCell(plain, pin);

    const formatted = plain.includes(" ")
      ? compared.replaceAll(
          /\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?/gu,
          (version) => `\`${version}\``
        )
      : compared;

    return `${formatted}${markers.join("")}`;
  };

  const headers = [
    "Tier",
    "Repo",
    "Why this tier",
    "Effect",
    "Alchemy",
    "XState · bridge",
    "Seen / checked",
    "Studied",
  ];

  const rows = peers.map((peer) => [
    peer.tier,
    `[${peer.repo}](https://github.com/${peer.repo})`,
    cell(peer.reason),
    annotatedVersion(peer.versions.effect, pins.effect),
    annotatedVersion(peer.versions.alchemy, pins.alchemy),
    peer.versions.xstate === "—" && peer.versions.xstateEffect === "—"
      ? "—"
      : `${annotatedVersion(peer.versions.xstate, pins.xstate)} · ${annotatedVersion(peer.versions.xstateEffect, pins.xstateEffect)}`,
    `${peer.firstSeen} · ${peer.checked}`,
    peer.studied,
  ]);

  const columns = headers.flatMap((_header, index) =>
    rows.length > 0 && rows.every((row) => row[index] === "—") ? [] : [index]
  );

  return [
    "Drift: = matches our pin; ≠ differs from our pin. Pairs: XState then @xstate/effect; first seen then checked.",
    "",
    ...rows.flatMap((row) => [
      `- **${row[1]}**: tier ${row[0]}.`,
      ...columns.flatMap((index) =>
        index > 1 ? [`  - ${headers[index]}: ${row[index]}`] : []
      ),
    ]),
    "",
    ...notes.map(
      (note, index) => `${footnoteNumber(index + 1)} ${cell(note)}  `
    ),
  ].join("\n");
};

const shared = (markdown: string): ComponentDefinition => ({
  agent: () => parseContentMarkdown(markdown).children,
  human: () => parseContentMarkdown(markdown).children,
});

export const peerComponentRegistry = (peers: readonly Peer[], pins: Pins) => {
  const { tailing, alsoSeen } = partitionPeers(peers);

  const pinList = [
    `- **Effect**: ${pins.effect}`,
    `- **Alchemy**: ${pins.alchemy}`,
    `- **XState**: ${pins.xstate}`,
    `- **@xstate/effect**: ${pins.xstateEffect}`,
  ].join("\n");

  const sources = [...tailing, ...alsoSeen]
    .map(
      (peer) =>
        `- **${peer.repo}**, \`${peer.branch}\`, checked ${peer.checked}: ${peer.sources
          .map(
            (source) =>
              `[${source.label}](https://github.com/${peer.repo}/blob/${peer.commit}/${source.path})`
          )
          .join(", ")}.`
    )
    .join("\n");

  return createComponentRegistry({
    PeerPins: shared(pinList),
    PeerRoster: shared(peerList(tailing, pins)),
    PeerSources: shared(sources),
    PeersAlsoSeen: shared(
      `<details>\n<summary>Also seen: C–F (${alsoSeen.length} peers)</summary>\n\n${peerList(alsoSeen, pins)}\n\n</details>`
    ),
  });
};

export const renderPeers = (
  template: string,
  peers: readonly Peer[],
  pins: Pins
) =>
  renderSvxMarkdown(template, "human", {}, peerComponentRegistry(peers, pins));
