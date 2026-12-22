import { expect, it } from "@effect/vitest";
import {
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";

import { stopWarmCheck, warmCheckLayerWith } from "../src/client.js";
import { claimEndpoint, endpointFor, readRecord } from "../src/endpoint.js";
import { disabledWarmCheckLayer } from "../src/off.js";
import { processStartTime, signalVerified } from "../src/process-identity.js";
import { warmCheckServer } from "../src/server.js";
import { WarmCheck, warmCheckCapabilities } from "../src/warm-check.js";
import {
  isProcessAlive,
  makeCheckout,
  plantedBugs,
  plantedCodes,
  platformLayer,
  runtimeConfig,
} from "./fixtures/checkout.js";

const app = { scope: "project", target: "@fixture/app" } as const;

const appFile = "packages/app/src/index.ts";

const modeOf = Effect.fnUntraced(function* modeOf(file: string) {
  const fs = yield* FileSystem.FileSystem;

  return (yield* fs.stat(file)).mode % 0o1000;
});

const check = WarmCheck.use((service) => service.checkTypes(app));

const childrenOfThisProcess = Effect.gen(function* childrenOfThisProcess() {
  const fs = yield* FileSystem.FileSystem;
  const tasks = yield* fs.readDirectory("/proc/self/task");

  const lists = yield* Effect.forEach(
    tasks,
    (task) =>
      fs
        .readFileString(`/proc/self/task/${task}/children`)
        .pipe(Effect.orElseSucceed(() => "")),
    { concurrency: 8 }
  );

  return lists.flatMap((text) => text.split(" ").filter(Boolean));
}).pipe(Effect.orElseSucceed((): readonly string[] => []));

it.layer(platformLayer)("warm check server", (test) => {
  test.effect(
    "serves over a private socket, and leaves nothing when its scope closes",
    () =>
      Effect.gen(function* privateSocket() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const checkout = yield* makeCheckout;
        yield* checkout.write(appFile, plantedBugs);

        yield* Effect.gen(function* serveAndAsk() {
          const endpoint = yield* endpointFor(checkout.root);

          const layer = warmCheckLayerWith({
            root: path.join(checkout.root, "packages/app"),
            startServer: false,
          });

          yield* Effect.gen(function* whileServing() {
            yield* warmCheckServer({
              compiler: checkout.recordedCompiler,
              root: checkout.root,
            });
            expect(yield* modeOf(endpoint.socket)).toBe(0o600);
            expect(yield* modeOf(endpoint.record)).toBe(0o600);
            expect(yield* modeOf(endpoint.directory)).toBe(0o700);

            const warm = yield* check.pipe(Effect.provide(layer));
            expect(warm.source).toBe("warm");
            expect(warm.diagnostics.map(({ code }) => code)).toEqual(
              plantedCodes
            );

            const second = yield* Effect.exit(
              warmCheckServer({ root: checkout.root })
            );

            expect(Exit.isFailure(second) && String(second.cause)).toContain(
              `Process ${process.pid} already serves this checkout`
            );
          }).pipe(Effect.scoped);

          expect(yield* fs.exists(endpoint.socket)).toBe(false);
          expect(yield* fs.exists(endpoint.record)).toBe(false);
          expect(
            (yield* checkout.startedCompilers).filter(isProcessAlive)
          ).toEqual([]);

          const cold = yield* check.pipe(Effect.provide(layer));
          expect(cold.source).toBe("cold");
          expect(cold.diagnostics.map(({ code }) => code)).toEqual(
            plantedCodes
          );

          const status = yield* WarmCheck.use((service) => service.status).pipe(
            Effect.provide(layer)
          );

          expect(status).toMatchObject({ memoryBytes: 0, mode: "cold" });
          expect(status.note).toContain("No warm compiler is running");
          expect(yield* fs.exists(endpoint.socket)).toBe(false);
        }).pipe(Effect.provide(runtimeConfig(checkout.runtime)));
      })
  );

  test.effect(
    "starts its own process on first use, and stops it by verified PID",
    () =>
      Effect.gen(function* ownProcess() {
        const checkout = yield* makeCheckout;
        yield* checkout.write(appFile, plantedBugs);

        yield* Effect.gen(function* startAndStop() {
          const endpoint = yield* endpointFor(checkout.root);
          yield* Effect.addFinalizer(() =>
            stopWarmCheck(checkout.root).pipe(Effect.ignore)
          );
          const layer = warmCheckLayerWith({ root: checkout.root });

          const report = yield* check.pipe(Effect.provide(layer));
          expect(report.source).toBe("warm");
          expect(report.diagnostics.map(({ code }) => code)).toEqual(
            plantedCodes
          );

          const status = yield* WarmCheck.use((service) => service.status).pipe(
            Effect.provide(layer)
          );

          expect(status.mode).toBe("warm");

          const owner = Option.getOrThrow(yield* readRecord(endpoint));
          expect(owner.pid).not.toBe(process.pid);
          expect(owner.startedAt).toBe(
            Option.getOrThrow(yield* processStartTime(owner.pid))
          );

          yield* check.pipe(Effect.provide(layer));
          expect(yield* readRecord(endpoint)).toEqual(Option.some(owner));
          expect(yield* stopWarmCheck(checkout.root)).toBe(true);
        }).pipe(Effect.provide(runtimeConfig(checkout.runtime)));
      })
  );

  test.effect(
    "never signals a process whose start time differs, and replaces its record",
    () =>
      Effect.gen(function* reusedPid() {
        const fs = yield* FileSystem.FileSystem;
        const checkout = yield* makeCheckout;
        const reused = { pid: process.pid, startedAt: "someone else" };
        expect(yield* signalVerified(reused)).toBe(false);

        yield* Effect.gen(function* takeOver() {
          const endpoint = yield* endpointFor(checkout.root);
          yield* fs.makeDirectory(endpoint.directory, {
            mode: 0o700,
            recursive: true,
          });
          yield* fs.writeFileString(endpoint.record, JSON.stringify(reused));
          expect(yield* stopWarmCheck(checkout.root)).toBe(false);

          const startedAt = Option.getOrThrow(
            yield* processStartTime(process.pid)
          );

          yield* claimEndpoint(endpoint, { pid: process.pid, startedAt });
          expect(yield* readRecord(endpoint)).toEqual(
            Option.some({ pid: process.pid, startedAt })
          );
        }).pipe(Effect.provide(runtimeConfig(checkout.runtime)));
      })
  );

  test.effect("refuses a runtime folder other users can open", () =>
    Effect.gen(function* openRuntime() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const checkout = yield* makeCheckout;
      const shared = path.join(checkout.runtime, "rat-warm-check");
      yield* fs.makeDirectory(shared);
      yield* fs.chmod(shared, 0o755);

      yield* Effect.gen(function* serveShared() {
        const failure = yield* Effect.flip(
          warmCheckServer({ root: checkout.root })
        );

        expect(failure._tag).toBe("EndpointUnavailable");
        expect(failure.message).toContain(shared);

        const report = yield* check.pipe(
          Effect.provide(warmCheckLayerWith({ root: checkout.root }))
        );

        expect(report.source).toBe("cold");
      }).pipe(Effect.provide(runtimeConfig(checkout.runtime)));
    })
  );

  test.effect("goes idle ten minutes after the last call, not the first", () =>
    Effect.gen(function* idleExit() {
      const checkout = yield* makeCheckout;

      yield* Effect.gen(function* serveIdle() {
        const { idle, service } = yield* warmCheckServer({
          root: checkout.root,
        });

        const waiting = yield* Effect.forkScoped(idle, {
          startImmediately: true,
        });

        yield* TestClock.adjust("9 minutes");
        yield* Effect.exit(service.readSymbol({ symbol: "not a symbol" }));
        yield* TestClock.adjust("9 minutes");
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 minute");
        yield* Fiber.join(waiting);
      }).pipe(Effect.provide(runtimeConfig(checkout.runtime)));
    })
  );
});

it.layer(platformLayer)("warm check turned off", (test) => {
  test.effect(
    "answers every capability without a socket or a child process",
    () =>
      Effect.gen(function* disabled() {
        const fs = yield* FileSystem.FileSystem;
        const checkout = yield* makeCheckout;
        const before = yield* childrenOfThisProcess;

        yield* Effect.gen(function* askEverything() {
          const [checkTypes, findSymbol, readSymbol, warmStatus] =
            warmCheckCapabilities;

          expect((yield* Effect.flip(checkTypes.handler(app)))._tag).toBe(
            "WarmCheckDisabled"
          );
          expect(
            (yield* Effect.flip(findSymbol.handler({ name: "retry" })))._tag
          ).toBe("WarmCheckDisabled");
          expect(
            (yield* Effect.flip(
              readSymbol.handler({ symbol: "effect/Effect#retry" })
            ))._tag
          ).toBe("WarmCheckDisabled");
          expect(yield* warmStatus.handler({})).toMatchObject({
            compilerVersion: "unavailable",
            memoryBytes: 0,
            mode: "cold",
          });
        }).pipe(
          Effect.provide(
            Layer.merge(disabledWarmCheckLayer, runtimeConfig(checkout.runtime))
          )
        );

        expect(yield* fs.readDirectory(checkout.runtime)).toEqual([]);
        expect(yield* childrenOfThisProcess).toEqual(before);
      })
  );

  test("the contracts keep stable tool names", () => {
    expect(warmCheckCapabilities.map(({ contract }) => contract.name)).toEqual([
      "check_types",
      "find_symbol",
      "read_symbol",
      "warm_status",
    ]);
    expect(
      warmCheckCapabilities.every(
        ({ contract }) =>
          contract.annotations.readOnly && Schema.isSchema(contract.output)
      )
    ).toBe(true);
  });
});
