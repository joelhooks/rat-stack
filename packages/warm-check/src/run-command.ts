import { Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const outsideGitHook = {
  GIT_DIR: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_PREFIX: undefined,
  GIT_WORK_TREE: undefined,
};

export const runCommand = Effect.fnUntraced(function* runCommand(
  cwd: string,
  command: string,
  args: readonly string[]
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const handle = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      cwd,
      env: outsideGitHook,
      extendEnv: true,
      forceKillAfter: "2 seconds",
      stdin: "ignore",
    })
  );

  const [stdout, stderr, exit] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(handle.stdout)),
      Stream.mkString(Stream.decodeText(handle.stderr)),
      handle.exitCode,
    ],
    { concurrency: "unbounded" }
  );

  return { exit: Number(exit), stderr, stdout };
}, Effect.scoped);
