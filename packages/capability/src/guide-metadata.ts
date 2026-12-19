import { Option, Predicate, Schema } from "effect";
import type { JsonSchema } from "effect";

import type { AnyContract } from "./contract.js";

export const GuideMetadata = Schema.Struct({
  example: Schema.optionalKey(Schema.Json),
  inputs: Schema.Array(
    Schema.Struct({ name: Schema.String, required: Schema.Boolean })
  ),
  job: Schema.optionalKey(Schema.String),
  summary: Schema.String,
});

export const firstClause = (description: string) => {
  const line = description.split("\n")[0] ?? "";
  const end = line.search(/[.:;](?:\s|$)/u);

  return (end === -1 ? line : line.slice(0, end)).trim();
};

const requiredNames = ({ required }: JsonSchema.JsonSchema) =>
  Array.isArray(required)
    ? required.filter((name) => Predicate.isString(name))
    : [];

const encodeJson = Schema.encodeUnknownOption(Schema.Json);

const exampleOf = (contract: AnyContract): Schema.Json | undefined => {
  const declared = contract.guide.example ?? {};

  return Schema.decodeOption(contract.input)(declared).pipe(
    Option.flatMap(() => encodeJson(declared)),
    Option.getOrUndefined
  );
};

export const guideMetadata = (
  contract: AnyContract,
  input: JsonSchema.JsonSchema
): typeof GuideMetadata.Type => {
  const example = exampleOf(contract);
  const { job } = contract.guide;
  const required = new Set(requiredNames(input));

  const base = {
    inputs: Object.keys(contract.input.fields)
      .toSorted(
        (left, right) =>
          Number(required.has(right)) - Number(required.has(left)) ||
          left.localeCompare(right)
      )
      .map((name) => ({ name, required: required.has(name) })),
    summary: firstClause(contract.description),
  };

  const guide = job === undefined ? base : { ...base, job };

  return example === undefined ? guide : { ...guide, example };
};
