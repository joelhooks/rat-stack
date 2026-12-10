import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export class ContactVaultWriter extends Context.Service<
  ContactVaultWriter,
  {
    readonly write: (
      requestId: string,
      envelope: string
    ) => Effect.Effect<void>;
    readonly writeQualified: (
      requestId: string,
      sealed: { readonly contact: string; readonly evidence: string }
    ) => Effect.Effect<void>;
    readonly forget: (requestId: string) => Effect.Effect<void>;
    readonly hide: (requestId: string) => Effect.Effect<void>;
  }
>()("@rat-stack/swag/Vault/ContactVaultWriter") {}
