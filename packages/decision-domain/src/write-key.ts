import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { sha256Hex } from "./digest.ts";
import type { WriteReceipt } from "./values.ts";

type Write = typeof WriteReceipt.Type;

export interface WriteCheck {
  readonly outcome: "conflict" | "new" | "replayed";
  readonly write: Write | undefined;
}

const outcomeOf = (prior: Write, write: Write) =>
  prior.command === write.command && prior.digest === write.digest
    ? "replayed"
    : "conflict";

export const checkWrite = Effect.fn("DecisionDomain.checkWrite")(
  function* checkWrite(
    writes: readonly Write[],
    command: string,
    key: string | undefined,
    content: string
  ): Effect.fn.Return<WriteCheck> {
    if (key === undefined) {
      return { outcome: "new", write: undefined };
    }

    const write = { key, command, digest: yield* sha256Hex(content) };

    const prior = Option.fromUndefinedOr(
      writes.find((entry) => entry.key === key)
    );

    return {
      outcome: Option.match(prior, {
        onNone: () => "new" as const,
        onSome: (entry) => outcomeOf(entry, write),
      }),
      write,
    };
  }
);
