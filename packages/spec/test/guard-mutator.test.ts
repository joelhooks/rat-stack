import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Option,
  Path,
} from "effect";

import { checkGuardMutations } from "../src/index.js";

const remove = (name: string) => ({
  name,
  apply: (source: string) =>
    source.includes(name)
      ? Option.some(source.replace(name, ""))
      : Option.none<string>(),
});

const guarded = ["expired", "revoked"].map(remove);

const original = "expired revoked disabled";

const fixture = Effect.gen(function* fixture() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(yield* fs.makeTempDirectoryScoped(), "deny.txt");
  yield* fs.writeFileString(target, original);

  const verify = Effect.fnUntraced(function* verify(copy: string) {
    const denied = (yield* fs.readFileString(copy)).split(" ");

    for (const state of ["expired", "revoked"]) {
      if (!denied.includes(state)) {
        return yield* Effect.fail(`allowed ${state}`);
      }
    }

    return yield* Effect.void;
  });

  return { fs, target, verify };
});

it.layer(NodeServices.layer)("single-guard mutations", (test) => {
  test.effect(
    "kills each deletion independently and leaves the original alone",
    () =>
      Effect.gen(function* independent() {
        const { fs, target, verify } = yield* fixture;
        const report = yield* checkGuardMutations(target, guarded, verify);
        expect(report).toEqual({
          total: 2,
          killed: 2,
          survived: 0,
          results: [
            { name: "expired", status: "killed", detail: "allowed expired" },
            { name: "revoked", status: "killed", detail: "allowed revoked" },
          ],
        });
        expect(yield* fs.readFileString(target)).toBe(original);
      })
  );

  test.effect("identifies the exact guard that the suite never exercises", () =>
    Effect.gen(function* survivor() {
      const { target, verify } = yield* fixture;

      const report = yield* checkGuardMutations(
        target,
        [...guarded, remove("disabled")],
        verify
      );

      expect(report.survived).toBe(1);
      expect(
        report.results
          .filter(({ status }) => status === "survived")
          .map(({ name }) => name)
      ).toEqual(["disabled"]);
    })
  );

  test.effect(
    "does not credit an already failing suite or a missing replacement",
    () =>
      Effect.gen(function* invalidRun() {
        const { fs, target, verify } = yield* fixture;

        const baseline = yield* Effect.flip(
          checkGuardMutations(target, guarded, () => Effect.fail("already red"))
        );

        expect(baseline).toBe("already red");

        const missing = yield* Effect.flip(
          checkGuardMutations(target, [remove("unknown")], verify)
        );

        expect(missing).toMatchObject({ guard: "unknown" });
        expect(yield* fs.readFileString(target)).toBe(original);
      })
  );

  test.effect("interrupts a live check and releases its copy", () =>
    Effect.gen(function* interrupted() {
      const { fs, target } = yield* fixture;
      const started = yield* Deferred.make<string>();

      const verify = Effect.fnUntraced(function* verify(copy: string) {
        if ((yield* fs.readFileString(copy)) !== original) {
          yield* Deferred.succeed(started, copy);

          return yield* Effect.never;
        }

        return yield* Effect.void;
      });

      const fiber = yield* Effect.forkChild(
        checkGuardMutations(target, guarded, verify)
      );

      const copy = yield* Deferred.await(started);
      expect(yield* fs.readFileString(target)).toBe(original);
      yield* Fiber.interrupt(fiber);
      const exit = yield* Fiber.await(fiber);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
        true
      );
      expect(yield* fs.exists(copy)).toBe(false);
      expect(yield* fs.readFileString(target)).toBe(original);
    })
  );
});
