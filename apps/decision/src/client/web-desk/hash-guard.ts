import { specificsHash } from "@rat-stack/decision-domain/digest";
import { Guard } from "@rat-stack/decision-domain/values";
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { DeskMessage } from "./message.ts";

export class HashGuard extends Command.Service<HashGuard>()(
  "web-desk/HashGuard",
  {
    args: {
      id: Schema.String,
      contentDigest: Schema.String,
      specifics: Guard.fields.specifics,
    },
    success: DeskMessage.cases.HashedGuard,
  }
) {
  static readonly layer = this.toLayer(
    Effect.succeed(
      Effect.fnUntraced(function* hashGuard({ contentDigest, id, specifics }) {
        return DeskMessage.HashedGuard({
          id,
          contentDigest,
          specificsHash: yield* specificsHash({ specifics }).pipe(Effect.orDie),
        });
      })
    )
  );
}
