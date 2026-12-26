import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Approval, Authorize, toHttpApi } from "@rat-stack/capability";
import { layerSubprocess } from "@rat-stack/capability/sandbox-node";
import { Effect, FileSystem, Layer, Path, Schema } from "effect";
import { McpServer } from "effect/ai";
import { Etag, HttpPlatform } from "effect/http";
import { HttpApiTest } from "effect/http-api";
import { decode, encode } from "fast-png";

import {
  makeMcpClient,
  serverLayer,
} from "../../capability/test/mcp-harness.js";
import { boxCapabilities, boxCodeMode } from "../src/index.js";
import { Pick } from "../src/select.js";
import { Primitive } from "../src/shapes.js";
import { boxToolServer } from "../src/stdio.js";
import { makeBench } from "./bench.js";

const GREY = 128;

const disc = () => {
  const size = 200;
  const data = new Uint8Array(size * size * 3).fill(GREY);

  for (let place = 0; place < size * size; place += 1) {
    const x = place % size;
    const y = Math.floor(place / size);

    if (Math.hypot(x - 100, y - 100) <= 50) {
      data.set([220, 120, 90], place * 3);
    }
  }

  return encode({ width: size, height: size, data, channels: 3, depth: 8 });
};

const mount = (policy = Authorize.allowAll) => {
  const bench = makeBench(new Map([["disc.png", disc()]]));
  const support = Layer.mergeAll(bench.layer, policy, Approval.denyAll);

  return {
    bench,
    support,
    app: boxToolServer.pipe(Layer.provide(serverLayer), Layer.provide(support)),
  };
};

const Reply = Schema.fromJsonString(
  Schema.Struct({
    gaps: Schema.Array(
      Schema.Struct({
        view: Schema.String,
        cageMm: Schema.NullOr(Schema.Finite),
      })
    ),
  })
);

const decodeReply = Schema.decodeUnknownEffect(Reply);

const box = {
  form: Primitive.cases.Box.make({
    size: { x: 40, y: 40, z: 40 },
    segments: { x: 2, y: 2, z: 2 },
  }),
};

it.effect(
  "an agent sees the model over its picture, with the gap in millimetres",
  () =>
    Effect.gen(function* overPicture() {
      const client = yield* makeMcpClient(mount().app);

      const call = (name: string, input: Schema.JsonObject) =>
        client["tools/call"]({ name, arguments: input });

      yield* call("box_open", {});
      yield* call("box_reference", {
        plates: [
          {
            view: "front",
            file: "disc.png",
            origin: [100, 100],
            mmPerPixel: 0.4,
          },
        ],
      });
      const added = yield* call("box_add", box);
      const [text, picture] = added.content;

      if (text?.type !== "text" || picture?.type !== "image") {
        return expect.unreachable("a move should return words, then a picture");
      }

      const { gaps } = yield* decodeReply(text.text);
      const image = decode(picture.data);

      expect(text.text).not.toContain("base64");
      expect(image.width).toBeGreaterThan(200);
      expect(gaps).toHaveLength(1);
      expect(gaps[0]?.view).toBe("front");
      expect(gaps[0]?.cageMm).toBeGreaterThan(1.5);
      expect(gaps[0]?.cageMm).toBeLessThan(5);

      return yield* Effect.void;
    }).pipe(Effect.scoped)
);

it.effect("a misspelled field is refused, and nothing changes", () =>
  Effect.gen(function* misspelled() {
    const { app, bench } = mount();
    const client = yield* makeMcpClient(app);

    yield* client["tools/call"]({ name: "box_open", arguments: {} });
    yield* client["tools/call"]({ name: "box_add", arguments: box });
    const before = bench.files.models.get("autosave");

    const refused = yield* Effect.result(
      client["tools/call"]({
        name: "box_move",
        arguments: {
          on: [Pick.cases.All.make({ kind: "vertices" })],
          by: { zz: 5 },
        },
      })
    );

    expect(JSON.stringify(refused)).toContain("zz");
    expect(bench.files.models.get("autosave")).toEqual(before);
  }).pipe(Effect.scoped)
);

it.effect("a program can run several moves through the same tools", () =>
  Effect.gen(function* program() {
    const { support } = mount();

    const code = `
      await tools.box_open({});
      await tools.box_add({ ...${JSON.stringify(box)}, picture: false });
      const cut = await tools.box_cut({ at: { x: 20, y: -5, z: 20 }, picture: false });
      return cut.counts.faces;
    `;

    const app = McpServer.toolkit(boxCodeMode.toolkit).pipe(
      Layer.provide(boxCodeMode.layer),
      Layer.provide(serverLayer),
      Layer.provide(support),
      Layer.provide(layerSubprocess().pipe(Layer.provide(NodeServices.layer)))
    );

    const client = yield* makeMcpClient(app);

    const answer = yield* client["tools/call"]({
      name: "execute",
      arguments: { code },
    });

    expect(answer.structuredContent).toMatchObject({ result: 16 });
  }).pipe(Effect.scoped)
);

it.effect(
  "without a policy that allows it, no call starts or writes anything",
  () =>
    Effect.gen(function* denied() {
      const { app, bench } = mount(Authorize.denyAll);
      const client = yield* makeMcpClient(app);

      for (const { contract } of boxCapabilities) {
        const answer = yield* Effect.result(
          client["tools/call"]({ name: contract.name, arguments: {} })
        );

        expect(JSON.stringify(answer)).toMatch(/AuthorizationDenied|Invalid/u);
      }

      expect(bench.engine.calls).toEqual([]);
      expect(bench.files.models.size).toBe(0);
    }).pipe(Effect.scoped)
);

const webServices = Layer.mergeAll(
  Etag.layerWeak,
  HttpPlatform.layer.pipe(Layer.provide(NodeServices.layer))
).pipe(Layer.provideMerge(Etag.layerWeak));

const overHttp = Effect.fnUntraced(function* overHttp(
  policy: typeof Authorize.allowAll
) {
  const { bench, support } = mount(policy);
  const http = toHttpApi("Box", boxCapabilities);

  yield* Effect.gen(function* everyKind() {
    const { capabilities: routes } = yield* HttpApiTest.groups(http.api, [
      "capabilities",
    ]);

    const refusals = yield* Effect.all([
      Effect.flip(routes.box_open({ payload: {} })),
      Effect.flip(routes.box_add({ payload: box })),
      Effect.flip(routes.box_save({ payload: { name: "taken" } })),
      Effect.flip(routes.box_who({ payload: {} })),
      Effect.flip(routes.box_undo({ payload: {} })),
    ]);

    expect(refusals.map(({ _tag }) => _tag)).toEqual(
      refusals.map(() => "AuthorizationDenied")
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      http.layer.pipe(Layer.provideMerge(Layer.merge(support, webServices)))
    )
  );

  expect(bench.engine.calls).toEqual([]);
  expect(bench.files.models.size).toBe(0);
});

it.effect(
  "over HTTP every call is refused, and nothing starts or is written",
  () =>
    Effect.gen(function* http() {
      yield* overHttp(Authorize.denyAll);
      yield* overHttp(Authorize.allowAll);
    })
);

it.effect("the tools never reach the engine's adapter by import", () =>
  Effect.gen(function* boundary() {
    const files = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const source = yield* path.fromFileUrl(new URL("../src/", import.meta.url));
    const hosts = new Set(["baku.ts", "stdio.ts", "main.ts"]);

    for (const name of yield* files.readDirectory(source)) {
      const text = yield* files.readFileString(path.join(source, name));

      if (!hosts.has(name)) {
        expect(text, name).not.toMatch(/\/(?:baku|stdio)\.js"/u);
      }
    }
  }).pipe(Effect.provide(NodeServices.layer))
);
