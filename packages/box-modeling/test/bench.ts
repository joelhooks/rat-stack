import { NodeServices } from "@effect/platform-node";
import { Effect, Layer, Option } from "effect";

import { BadModel } from "../src/failures.js";
import { fakeEngine } from "../src/fake.js";
import { BenchFiles } from "../src/files.js";
import { soloLedger } from "../src/ledger.js";
import { memoryMessenger } from "../src/messenger.js";
import type { SavedPart } from "../src/part.js";
import { Workbench } from "../src/workbench.js";

export const memoryFiles = (pictures: ReadonlyMap<string, Uint8Array>) => {
  const models = new Map<string, typeof SavedPart.Type>();
  const state = { full: false };

  const layer = Layer.succeed(
    BenchFiles,
    BenchFiles.of({
      readPicture: Effect.fn("MemoryFiles.readPicture")((name) =>
        Effect.succeed(pictures.get(name) ?? new Uint8Array())
      ),
      keepPicture: Effect.fn("MemoryFiles.keepPicture")(() =>
        Effect.succeed(null)
      ),
      readModel: Effect.fn("MemoryFiles.readModel")((name) =>
        Effect.succeed(Option.fromNullishOr(models.get(name)))
      ),
      writeModel: Effect.fn("MemoryFiles.writeModel")((name, part) =>
        Effect.suspend(() => {
          if (state.full) {
            return Effect.fail(
              new BadModel({ model: name, why: "the disk is full." })
            );
          }

          models.set(name, part);

          return Effect.succeed([name]);
        })
      ),
    })
  );

  return { layer, models, state };
};

export const makeBench = (
  pictures: ReadonlyMap<string, Uint8Array> = new Map()
) => {
  const engine = fakeEngine();
  const files = memoryFiles(pictures);
  const messenger = memoryMessenger();

  const layer = Workbench.layer.pipe(
    Layer.provide(Layer.mergeAll(engine.layer, files.layer, soloLedger)),
    Layer.provideMerge(messenger.layer),
    Layer.provideMerge(NodeServices.layer)
  );

  return { engine, files, messenger, layer };
};
