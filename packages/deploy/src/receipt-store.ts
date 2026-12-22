import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Schema,
} from "effect";

import {
  ApplyReceiptSchema,
  DeployStepError,
  DeployVerdictSchema,
  RollbackReceiptSchema,
} from "./contracts.js";
import type {
  ApplyReceipt,
  DeployVerdict,
  RollbackReceipt,
} from "./contracts.js";
import { profileFolder } from "./profile-name.js";
import { RollbackRefused } from "./rollback-refused.js";
import { logSafeDeployFailure } from "./safe-failure-log.js";
import { WatchReceiptSchema } from "./watch-receipt.js";
import type { WatchReceipt } from "./watch-receipt.js";

const ApplyReceiptJson = Schema.fromJsonString(ApplyReceiptSchema);

const decodeApplyReceipt = Schema.decodeEffect(ApplyReceiptJson);

const encodeApplyReceipt = Schema.encodeEffect(ApplyReceiptJson);

const decodePreviousVersions = Schema.decodeUnknownEffect(
  Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString)
);

const encodeRollbackReceipt = Schema.encodeEffect(
  Schema.fromJsonString(RollbackReceiptSchema)
);

const encodeDeployVerdict = Schema.encodeEffect(
  Schema.fromJsonString(DeployVerdictSchema, { space: 2 })
);

const encodeWatchReceipt = Schema.encodeEffect(
  Schema.fromJsonString(WatchReceiptSchema, { space: 2 })
);

export class ReceiptStore extends Context.Service<
  ReceiptStore,
  {
    readonly readApply: (
      profile: string,
      path?: string
    ) => Effect.Effect<
      { readonly path: string; readonly receipt: ApplyReceipt },
      RollbackRefused
    >;
    readonly saveApply: (
      profile: string,
      receipt: ApplyReceipt
    ) => Effect.Effect<string, DeployStepError>;
    readonly saveRollback: (
      receipt: RollbackReceipt
    ) => Effect.Effect<string, DeployStepError>;
    readonly saveVerdict: (
      profile: string,
      verdict: DeployVerdict
    ) => Effect.Effect<string, DeployStepError>;
    readonly saveWatch: (
      receipt: WatchReceipt
    ) => Effect.Effect<string, DeployStepError>;
  }
>()("@rat-stack/deploy/receipt-store/ReceiptStore") {
  static layer = (directory = "../../.rat/deploy") =>
    Layer.effect(
      ReceiptStore,
      Effect.gen(function* makeReceiptStore() {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;

        const write = Effect.fn("ReceiptStore.write")(
          function* write(path: string, text: string) {
            yield* fs.makeDirectory(path.slice(0, path.lastIndexOf("/")), {
              recursive: true,
            });

            const temporary = yield* fs.makeTempFile({
              directory: path.slice(0, path.lastIndexOf("/")),
            });

            yield* fs.writeFileString(temporary, text, { mode: 0o600 });
            yield* fs.rename(temporary, path);

            return path;
          },
          Effect.tapError((cause) =>
            logSafeDeployFailure(cause, "apply", "receipt-write-refused")
          ),
          Effect.mapError(
            () =>
              new DeployStepError({
                keys: [],
                reason: "receipt-write-refused",
                step: "apply",
              })
          )
        );

        const readApply = Effect.fn("ReceiptStore.readApply")(
          function* readApply(profile: string, requested?: string) {
            let path = `${profileFolder(directory, profile)}/last-apply.json`;

            if (requested !== undefined) {
              path = paths.isAbsolute(requested)
                ? requested
                : paths.resolve("../..", requested);
            }

            const stat = yield* fs.stat(path);

            if (stat.size > 1_048_576) {
              return yield* new RollbackRefused({
                reason: "recovery-receipt-too-large",
              });
            }

            const receipt = yield* fs
              .readFileString(path)
              .pipe(Effect.flatMap(decodeApplyReceipt));

            if (
              receipt.profile !== profile ||
              Object.keys(receipt.previousVersions ?? {}).length === 0
            ) {
              return yield* new RollbackRefused({
                reason: "recovery-receipt-profile-or-targets-invalid",
              });
            }

            return {
              path,
              receipt: {
                ...receipt,
                previousVersions: yield* decodePreviousVersions(
                  receipt.previousVersions
                ),
              },
            };
          },
          Effect.mapError((failure) =>
            Schema.is(RollbackRefused)(failure)
              ? failure
              : new RollbackRefused({
                  reason: "recovery-receipt-unavailable-or-invalid",
                })
          )
        );

        return ReceiptStore.of({
          readApply,
          saveApply: Effect.fn("ReceiptStore.saveApply")((profile, receipt) =>
            encodeApplyReceipt({
              ...receipt,
              profile,
            }).pipe(
              Effect.tapError((cause) =>
                logSafeDeployFailure(cause, "apply", "receipt-encoding-refused")
              ),
              Effect.mapError(
                () =>
                  new DeployStepError({
                    keys: [],
                    reason: "receipt-encoding-refused",
                    step: "apply",
                  })
              ),
              Effect.flatMap((text) =>
                write(
                  `${profileFolder(directory, profile)}/last-apply.json`,
                  text
                )
              )
            )
          ),
          saveRollback: Effect.fn("ReceiptStore.saveRollback")(
            function* saveRollback(receipt) {
              const time = yield* Clock.currentTimeMillis;

              const text = yield* encodeRollbackReceipt(receipt).pipe(
                Effect.tapError((cause) =>
                  logSafeDeployFailure(
                    cause,
                    "apply",
                    "receipt-encoding-refused"
                  )
                ),
                Effect.mapError(
                  () =>
                    new DeployStepError({
                      keys: [],
                      reason: "receipt-encoding-refused",
                      step: "apply",
                    })
                )
              );

              yield* write(
                `${profileFolder(directory, receipt.profile)}/rollback-${time}.json`,
                text
              );

              return yield* write(
                `${profileFolder(directory, receipt.profile)}/last-rollback.json`,
                text
              );
            }
          ),
          saveVerdict: Effect.fn("ReceiptStore.saveVerdict")(
            function* saveVerdict(profile, verdict) {
              const time = yield* Clock.currentTimeMillis;

              const text = yield* encodeDeployVerdict(verdict).pipe(
                Effect.tapError((cause) =>
                  logSafeDeployFailure(
                    cause,
                    "checks",
                    "verdict-encoding-refused"
                  )
                ),
                Effect.mapError(
                  () =>
                    new DeployStepError({
                      keys: [],
                      reason: "verdict-encoding-refused",
                      step: "checks",
                    })
                )
              );

              const path = yield* write(
                `${profileFolder(directory, profile)}/verdict-${time}.json`,
                text
              );

              yield* write(
                `${profileFolder(directory, profile)}/last-verdict.json`,
                text
              );

              return paths.resolve(path);
            }
          ),
          saveWatch: Effect.fn("ReceiptStore.saveWatch")(
            function* saveWatch(receipt) {
              const time = yield* Clock.currentTimeMillis;

              const text = yield* encodeWatchReceipt(receipt).pipe(
                Effect.tapError((cause) =>
                  logSafeDeployFailure(
                    cause,
                    "watch",
                    "receipt-encoding-refused"
                  )
                ),
                Effect.mapError(
                  () =>
                    new DeployStepError({
                      keys: [],
                      reason: "receipt-encoding-refused",
                      step: "watch",
                    })
                )
              );

              const path = yield* write(
                `${profileFolder(directory, receipt.profile)}/watch-${time}.json`,
                text
              );

              yield* write(
                `${profileFolder(directory, receipt.profile)}/last-watch.json`,
                text
              );

              return paths.resolve(path);
            }
          ),
        });
      })
    );
}
