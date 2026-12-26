import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { Approval, Authorize } from "@rat-stack/capability";
import { Clock, Effect, FileSystem, Layer, Path, Schema } from "effect";

import {
  // oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- The shared test client is a scoped factory, one for each agent in a story.
  makeMcpClient,
  serverLayer,
} from "../../capability/test/mcp-harness.js";
import type { Cage } from "../src/cage.js";
import { fakeEngine } from "../src/fake.js";
import { eventsOf, ledgerLayer } from "../src/ledger.js";
import type { LedgerConfig } from "../src/ledger.js";
import { memoryMessenger } from "../src/messenger.js";
import type { SavedPart } from "../src/part.js";
import { Pick } from "../src/select.js";
import { build, Primitive } from "../src/shapes.js";
import { sharingTools } from "../src/sharing-tools.js";
import { boxToolServer } from "../src/stdio.js";
import { Workbench } from "../src/workbench.js";
import { memoryFiles } from "./bench.js";

export const tube = build(
  Primitive.cases.Tube.make({
    along: "z",
    radius: 5,
    length: 12,
    sides: 8,
    segments: 3,
  })
);

export const pipeAt = (
  height: number,
  seamAt: number
): typeof SavedPart.Type => {
  const cage: typeof Cage.Type = {
    ...tube,
    positions: tube.positions.map(([x, y, z]) => [x, y, z + height]),
  };

  const levels = cage.positions.map((point) => Math.round(point[2]));
  const beside = seamAt + Math.sign(height) * 4;

  return {
    units: "mm",
    verts: cage.positions,
    faces: cage.faces,
    rings: {
      joint: levels.flatMap((z, vertex) => (z === seamAt ? [vertex] : [])),
    },
    groups: {
      "joint.support": levels.flatMap((z, vertex) =>
        z === beside ? [vertex] : []
      ),
    },
    locked: ["joint", "joint.support"],
    mirror: false,
  };
};

const Reply = Schema.Struct({
  isError: Schema.optionalKey(Schema.Boolean),
  content: Schema.Array(
    Schema.Struct({
      text: Schema.optionalKey(Schema.String),
      data: Schema.optionalKey(Schema.Uint8Array),
    })
  ),
});

const decodeReply = Schema.decodeUnknownEffect(Reply);

export const decodeTouched = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      touched: Schema.Struct({
        furthest: Schema.Array(Schema.Struct({ id: Schema.String })),
        rest: Schema.Array(Schema.String),
      }),
    })
  )
);

export const bare = ({
  version: _,
  ...part
}: Partial<typeof SavedPart.Type> = {}) => part;

export const agentIn = Effect.fnUntraced(function* agentIn(
  file: string,
  agent: string,
  role: "member" | "director",
  review?: (typeof LedgerConfig.Type)["review"]
) {
  const files = memoryFiles(new Map());
  const engine = fakeEngine();
  const clock = yield* Clock.clockWith(Effect.succeed);
  const messenger = memoryMessenger();

  const config: typeof LedgerConfig.Type = {
    file,
    model: "pipe",
    agent,
    directs: role === "director",
    ...(review === undefined ? undefined : { review }),
  };

  const events = eventsOf(config);

  files.models.set("upper", pipeAt(6, 0));
  files.models.set("lower", pipeAt(-6, 0));

  const support = Layer.mergeAll(
    Workbench.layer.pipe(
      Layer.provide(
        Layer.mergeAll(engine.layer, files.layer, ledgerLayer(config, events))
      )
    ),
    messenger.layer,
    Authorize.allowAll,
    Approval.denyAll
  );

  const client = yield* makeMcpClient(
    Layer.mergeAll(boxToolServer, sharingTools(config, events)).pipe(
      Layer.provide(serverLayer),
      Layer.provide(support),
      Layer.provide(NodeServices.layer),
      Layer.provideMerge(Layer.succeed(Clock.Clock, clock))
    )
  );

  const call = Effect.fnUntraced(function* call(
    name: string,
    input: Schema.JsonObject
  ) {
    const reply = yield* decodeReply(
      yield* client["tools/call"]({ name, arguments: input })
    );

    return {
      refused: reply.isError === true,
      said: reply.content.map(({ text = "" }) => text).join(" "),
      picture: reply.content.find(({ data }) => data !== undefined)?.data,
    };
  });

  const must = Effect.fnUntraced(function* must(
    name: string,
    input: Schema.JsonObject
  ) {
    const reply = yield* call(name, input);

    expect(reply.refused, reply.said).toBe(false);

    return reply;
  });

  const answer = (command: string, input: Schema.JsonObject) =>
    call(`model_${command}_send`, { target: "pipe", input });

  const saved = Effect.fnUntraced(function* saved(part: string) {
    yield* call("box_save", { name: "now", every_part: true, replace: true });

    return files.models.get(`now-${part}`);
  });

  return {
    agent,
    call,
    must,
    answer,
    models: files.models,
    saved,
    messenger,
    engine,
  };
});

export const openFolder = Effect.gen(function* openFolder() {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  return path.join(yield* files.makeTempDirectoryScoped(), "model.sqlite");
});

export const crew = Effect.gen(function* crew() {
  const file = yield* openFolder;
  const director = yield* agentIn(file, "team/director", "director");

  yield* director.must("box_open", { mirror: false, levels: 0 });

  for (const part of ["upper", "lower"]) {
    yield* director.must("box_import", {
      name: part,
      part,
      mirror: false,
      picture: false,
    });
    yield* director.must("box_share_seam", {
      seam: "joint",
      add: part === "lower",
      on: ["joint", "joint.support"].map((name) =>
        Pick.cases.Named.make({ name })
      ),
      sides: ["team/ann", "team/bea"],
    });
  }

  const ann = yield* agentIn(file, "team/ann", "member");
  const bea = yield* agentIn(file, "team/bea", "member");

  yield* ann.must("box_open", { part: "upper" });
  yield* bea.must("box_open", { part: "lower" });

  return {
    director,
    ann,
    bea,
    join: (
      agent: string,
      role: "member" | "director" = "member",
      review?: (typeof LedgerConfig.Type)["review"]
    ) => agentIn(file, agent, role, review),
  };
});

export const crewed = <A, E, R>(story: Effect.Effect<A, E, R>) =>
  story.pipe(Effect.scoped, Effect.provide(NodeServices.layer));
