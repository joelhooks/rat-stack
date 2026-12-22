import { implement } from "@rat-stack/capability/implement";
import type { Effect } from "effect";
import { Context } from "effect";

import { checkTypes, findSymbol, readSymbol, warmStatus } from "./contracts.js";
import type {
  CheckInput,
  CheckReport,
  FindInput,
  FindReport,
  ReadInput,
  SymbolDeclaration,
  WarmStatus,
} from "./contracts.js";
import type { CheckFailure, FindFailure, ReadFailure } from "./failures.js";

export class WarmCheck extends Context.Service<
  WarmCheck,
  {
    readonly checkTypes: (
      input: CheckInput
    ) => Effect.Effect<CheckReport, CheckFailure>;
    readonly findSymbol: (
      input: FindInput
    ) => Effect.Effect<FindReport, FindFailure>;
    readonly readSymbol: (
      input: ReadInput
    ) => Effect.Effect<SymbolDeclaration, ReadFailure>;
    readonly status: Effect.Effect<WarmStatus>;
  }
>()("@rat-stack/warm-check/warm-check/WarmCheck") {}

export const warmCheckCapabilities = [
  implement(checkTypes, (input) =>
    WarmCheck.use((service) => service.checkTypes(input))
  ),
  implement(findSymbol, (input) =>
    WarmCheck.use((service) => service.findSymbol(input))
  ),
  implement(readSymbol, (input) =>
    WarmCheck.use((service) => service.readSymbol(input))
  ),
  implement(warmStatus, () => WarmCheck.use((service) => service.status)),
] as const;
