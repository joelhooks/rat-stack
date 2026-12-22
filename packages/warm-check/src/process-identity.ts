import { Effect, FileSystem, Option, Schema } from "effect";

import { runCommand } from "./run-command.js";

export const ProcessIdentitySchema = Schema.Struct({
  pid: Schema.Int,
  startedAt: Schema.String,
});

export type ProcessIdentity = typeof ProcessIdentitySchema.Type;

const startTimeAfterCommandName = 19;

const processField = Effect.fnUntraced(function* processField(
  pid: number,
  field: "lstart=" | "rss="
) {
  const result = yield* runCommand("/", "ps", [
    "-o",
    field,
    "-p",
    String(pid),
  ]).pipe(Effect.option);

  return result.pipe(
    Option.map(({ stdout }) => stdout.trim()),
    Option.filter((value) => value !== "")
  );
});

const linuxStartTime = Effect.fnUntraced(function* linuxStartTime(pid: number) {
  const fs = yield* FileSystem.FileSystem;

  const stat = yield* fs
    .readFileString(`/proc/${pid}/stat`)
    .pipe(Effect.option);

  return stat.pipe(
    Option.flatMap((text) =>
      Option.fromUndefinedOr(
        text.slice(text.lastIndexOf(")") + 2).split(" ")[
          startTimeAfterCommandName
        ]
      )
    )
  );
});

export const processStartTime = Effect.fnUntraced(function* processStartTime(
  pid: number
) {
  return process.platform === "linux"
    ? yield* linuxStartTime(pid)
    : yield* processField(pid, "lstart=");
});

export const isSameProcess = Effect.fnUntraced(function* isSameProcess({
  pid,
  startedAt,
}: ProcessIdentity) {
  return Option.contains(yield* processStartTime(pid), startedAt);
});

export const residentBytes = Effect.fnUntraced(function* residentBytes(
  pid: number
) {
  const kilobytes = yield* processField(pid, "rss=");

  return kilobytes.pipe(Option.map((value) => Number(value) * 1024));
});

export const signalVerified = Effect.fn("WarmCheck.signalVerified")(
  function* signalVerified(identity: ProcessIdentity) {
    if (!(yield* isSameProcess(identity))) {
      return false;
    }

    return yield* Effect.sync(() => process.kill(identity.pid, "SIGTERM")).pipe(
      Effect.catchCause(() => Effect.succeed(false))
    );
  }
);
