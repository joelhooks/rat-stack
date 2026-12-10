import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

export class ContactVault extends Context.Service<
  ContactVault,
  {
    readonly read: (requestId: string) => Effect.Effect<Option.Option<string>>;
    readonly readEvidence: (
      requestId: string
    ) => Effect.Effect<Option.Option<string>>;
    readonly forget: (requestIds: readonly string[]) => Effect.Effect<void>;
  }
>()("@rat-stack/swag/Contact/ContactVault") {}
