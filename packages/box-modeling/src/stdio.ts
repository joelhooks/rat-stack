import { NodeServices } from "@effect/platform-node";
import { Approval, Authorize } from "@rat-stack/capability";
import { layerSubprocess } from "@rat-stack/capability/sandbox-node";
import { Effect, FileSystem, Layer, Logger, Predicate, Schema } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { Base64 } from "effect/encoding";

import { BakuConfig, bakuEngine } from "./baku.js";
import { commandMessenger, MessengerConfig } from "./command-messenger.js";
import type { Picture } from "./contracts.js";
import type { ModelEngine } from "./engine.js";
import { benchFilesLayer, FolderConfig } from "./files.js";
import { boxCodeMode, boxTools } from "./index.js";
import { eventsOf, LedgerConfig, ledgerLayer, soloLedger } from "./ledger.js";
import type { Ledger } from "./ledger.js";
import { noMessenger } from "./messenger.js";
import type { Messenger } from "./messenger.js";
import { sharingTools } from "./sharing-tools.js";
import { Workbench } from "./workbench.js";

export const HostConfig = Schema.Struct({
  engine: BakuConfig,
  folders: FolderConfig,
  codeMode: Schema.optionalKey(Schema.Boolean),
  shared: Schema.optionalKey(LedgerConfig),
  messenger: Schema.optionalKey(MessengerConfig),
});

const decodeHost = Schema.decodeUnknownEffect(
  Schema.fromJsonString(HostConfig)
);

const protocols = [
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05,
] as const;

const withoutPicture = (picture: typeof Picture.Type | undefined) =>
  picture === undefined || picture.file === null
    ? {}
    : { pictureFile: picture.file };

const textOf = (value: Schema.Json) => [
  { type: "text" as const, text: JSON.stringify(value) },
];

export const contentOf = (value: {
  readonly picture?: typeof Picture.Type;
}) => {
  const { picture, ...rest } = value;

  const text = {
    type: "text" as const,
    text: JSON.stringify({ ...rest, ...withoutPicture(picture) }),
  };

  if (picture === undefined) {
    return [text];
  }

  const data = Base64.decode(picture.base64);

  return Predicate.isTagged(data, "Success")
    ? [
        text,
        { type: "image" as const, data: data.success, mimeType: "image/png" },
      ]
    : [text];
};

const content = {
  box_open: contentOf,
  box_reference: contentOf,
  box_look: contentOf,
  box_check: contentOf,
  box_select: contentOf,
  box_add: contentOf,
  box_move: contentOf,
  box_place: contentOf,
  box_tidy: contentOf,
  box_extrude: contentOf,
  box_inset: contentOf,
  box_cut: contentOf,
  box_slide: contentOf,
  box_bevel: contentOf,
  box_join: contentOf,
  box_remove: contentOf,
  box_mirror: contentOf,
  box_name: contentOf,
  box_seam: contentOf,
  box_checkpoint: contentOf,
  box_undo: contentOf,
  box_save: textOf,
  box_import: contentOf,
  box_put_mesh: contentOf,
  box_put_morph: contentOf,
  box_morphs: textOf,
  box_put_skeleton: textOf,
  box_put_weights: textOf,
  box_weights: textOf,
  box_judge_weights: textOf,
  box_judge_morph: textOf,
  box_who: textOf,
  box_claim: textOf,
  box_ask: textOf,
  box_share_seam: textOf,
  box_note: textOf,
} as const;

export const boxToolServer = McpServer.toolkit(boxTools.toolkit, {
  content,
}).pipe(Layer.provideMerge(boxTools.layer));

const codeServer = McpServer.toolkit(boxCodeMode.toolkit).pipe(
  Layer.provideMerge(boxCodeMode.layer),
  Layer.provide(
    layerSubprocess({ maxOutputBytes: 1_048_576, maxToolCalls: 64 })
  )
);

export const boxBench = <E, R, E2, R2 = never>(
  engine: Layer.Layer<ModelEngine, E, R>,
  ledger: Layer.Layer<Ledger, E2>,
  messenger: Layer.Layer<Messenger, never, R2>
) =>
  Layer.mergeAll(
    Workbench.layer.pipe(Layer.provide(engine), Layer.provide(ledger)),
    messenger,
    Authorize.allowAll,
    Approval.denyAll
  );

const sharedLayers = (config: typeof LedgerConfig.Type) => {
  const events = eventsOf(config);

  return {
    ledger: ledgerLayer(config, events),
    tools: sharingTools(config, events),
  };
};

export const boxStdio = (config: typeof HostConfig.Type) => {
  const shared =
    config.shared === undefined
      ? { ledger: soloLedger, tools: Layer.empty }
      : sharedLayers(config.shared);

  return Layer.mergeAll(
    boxToolServer,
    config.codeMode === true ? codeServer : Layer.empty,
    shared.tools
  ).pipe(
    Layer.provide(
      McpServer.layerStdio({
        name: "box-modeling",
        version: "0.1.0",
        protocols,
      })
    ),
    Layer.provide(
      boxBench(
        bakuEngine(config.engine),
        shared.ledger,
        config.messenger === undefined
          ? noMessenger
          : commandMessenger(config.messenger)
      ).pipe(Layer.provide(benchFilesLayer(config.folders)))
    ),
    Layer.provide(Layer.succeed(Logger.LogToStderr, true)),
    Layer.provide(NodeServices.layer)
  );
};

export const loadHost = Effect.fn("BoxHost.load")(function* loadHost(
  file: string
) {
  const files = yield* FileSystem.FileSystem;
  const text = yield* files.readFileString(file);

  return yield* decodeHost(text);
});
