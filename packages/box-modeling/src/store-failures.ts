/* oxlint-disable eslint/max-classes-per-file -- The ways the shared file fails. */
import { Cause, Effect, Result, Schema } from "effect";

export class StoreBusy extends Schema.TaggedError<
  StoreBusy,
  { readonly brand: unique symbol }
>()("StoreBusy", { waitedMs: Schema.Natural }) {
  override get message() {
    return `Another process held the shared file for more than ${this.waitedMs} ms, so nothing was written. It is safe to try again.`;
  }
}

export class StoreBroken extends Schema.TaggedError<
  StoreBroken,
  { readonly brand: unique symbol }
>()("StoreBroken", { cause: Schema.Defect() }) {
  override readonly message =
    "The shared file can't be read or written. Nothing was changed. Fix: check the host's file path and permissions.";
}

export class CommandReused extends Schema.TaggedError<
  CommandReused,
  { readonly brand: unique symbol }
>()("CommandReused", { command: Schema.String }) {
  override get message() {
    return `The command id ${this.command} was already used for something else. Nothing was changed. Fix: leave the id out, or use a new one.`;
  }
}

export class OutdatedTools extends Schema.TaggedError<
  OutdatedTools,
  { readonly brand: unique symbol }
>()("OutdatedTools", { file: Schema.Natural, mine: Schema.Natural }) {
  override get message() {
    return `A newer version of these tools has opened this file (rules ${this.file}, and this process knows ${this.mine}). Nothing was changed. Fix: restart this tool server with the newest version.`;
  }
}

export const StoreFailure = Schema.Union([
  StoreBusy,
  StoreBroken,
  CommandReused,
  OutdatedTools,
]);

const isStoreFailure = Schema.is(StoreFailure);

export const namedStoreFailures = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  work.pipe(
    Effect.catchCause((cause) => {
      const defect = Cause.findDefect(cause);
      const found = Result.isSuccess(defect) ? defect.success : undefined;

      return isStoreFailure(found)
        ? Effect.fail<E | typeof StoreFailure.Type>(found)
        : Effect.failCause<E | typeof StoreFailure.Type>(cause);
    })
  );
