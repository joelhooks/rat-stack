import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";

import type { CardContent, Choice, ChoiceRow, Guard } from "./values.ts";

const encoder = new TextEncoder();

export const sha256Hex = Effect.fn("DecisionDomain.sha256Hex")(
  function* sha256Hex(text: string) {
    const digest = yield* Digest.Digest;

    return yield* digest.digestHex(Digest.sha256, encoder.encode(text));
  },
  Effect.provide(Digest.layerWebCrypto)
);

type Choices = readonly (typeof Choice.Type)[];

type Rows = readonly (typeof ChoiceRow.Type)[];

const choiceTuples = (choices: Choices) =>
  choices.map(({ value, label, receiptLabel, then }) => [
    value,
    label,
    receiptLabel ?? null,
    then ?? null,
  ]);

const rowTuples = (rows: Rows | undefined) =>
  (rows ?? []).map(({ key, label, options }) => [
    key,
    label,
    choiceTuples(options),
  ]);

export const specificsHash = (guard: Pick<typeof Guard.Type, "specifics">) =>
  sha256Hex(guard.specifics);

export const choicesHash = (choices: Choices, rows?: Rows) =>
  sha256Hex(
    JSON.stringify([
      "decision-domain/choices/v1",
      choiceTuples(choices),
      rowTuples(rows),
    ])
  );

export const contentDigest = ({
  title,
  choices,
  rows,
  guard,
}: Pick<typeof CardContent.Type, "title" | "choices" | "rows" | "guard">) =>
  sha256Hex(
    JSON.stringify([
      "decision-domain/content/v1",
      title,
      choiceTuples(choices),
      rowTuples(rows),
      guard?.specifics ?? null,
    ])
  );
