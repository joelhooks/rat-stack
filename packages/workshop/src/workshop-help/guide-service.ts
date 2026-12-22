import type { AssetReadError } from "@rat-stack/core/contracts";
import type { GuideRow } from "@rat-stack/core/workshop-content";
import { Context, Effect, Layer } from "effect";

export class SetupHelpGuide extends Context.Service<
  SetupHelpGuide,
  {
    readonly rows: Effect.Effect<
      readonly (typeof GuideRow.Type)[],
      AssetReadError
    >;
  }
>()("@rat-stack/workshop/workshop-help/guide-service/SetupHelpGuide") {
  static readonly layer = (rows: readonly (typeof GuideRow.Type)[]) =>
    Layer.succeed(SetupHelpGuide, { rows: Effect.succeed(rows) });
}
