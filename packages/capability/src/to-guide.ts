import { Effect, Option, Predicate, Schema } from "effect";

import type { AnyCapability, AnyContract } from "./contract.js";
import { inputJsonSchemaOf } from "./input-json-schema.js";
import { invokerFor } from "./to-code-mode.js";
import type { RequirementsOf } from "./to-toolkit.js";

export interface GuideInput {
  readonly name: string;
  readonly required: boolean;
}

export interface GuideEntry {
  readonly name: string;
  readonly summary: string;
  readonly method: string;
  readonly path: `/${string}`;
  readonly inputs: readonly GuideInput[];
  readonly job: string | undefined;
  readonly example: Schema.Json | undefined;
  readonly measurable: boolean;
}

export interface GuideOptions {
  readonly prefix?: `/${string}` | undefined;
}

export const firstClause = (description: string) => {
  const line = description.split("\n")[0] ?? "";
  const end = line.search(/[.:;](?:\s|$)/u);

  return (end === -1 ? line : line.slice(0, end)).trim();
};

const requiredNames = (contract: AnyContract) => {
  const { required } = inputJsonSchemaOf(contract.input);

  return Array.isArray(required)
    ? required.filter((name) => Predicate.isString(name))
    : [];
};

const exampleOf = (contract: AnyContract): Schema.Json | undefined => {
  const declared = contract.guide.example ?? {};

  return Schema.decodeUnknownOption(contract.input)(declared).pipe(
    Option.flatMap(() => Schema.encodeUnknownOption(Schema.Json)(declared)),
    Option.getOrUndefined
  );
};

export const guideEntry = (
  contract: AnyContract,
  options: GuideOptions = {}
): GuideEntry => {
  const required = new Set(requiredNames(contract));

  return {
    example: exampleOf(contract),
    inputs: Object.keys(contract.input.fields)
      .toSorted(
        (left, right) =>
          Number(required.has(right)) - Number(required.has(left)) ||
          left.localeCompare(right)
      )
      .map((name) => ({ name, required: required.has(name) })),
    job: contract.guide.job,
    measurable:
      contract.guide.measure !== false &&
      contract.annotations.readOnly &&
      !contract.annotations.openWorld &&
      !contract.needsApproval &&
      contract.authorization === undefined,
    method: contract.http?.method ?? "POST",
    name: contract.name,
    path: `${options.prefix ?? ""}${contract.http?.path ?? `/${contract.name}`}`,
    summary: firstClause(contract.description),
  };
};

export const toGuide = (
  capabilities: readonly AnyCapability[],
  options: GuideOptions = {}
): readonly GuideEntry[] =>
  capabilities.map((capability) => guideEntry(capability.contract, options));

const utf8Bytes = (value: Schema.Json) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

export const measureGuide = <const Caps extends readonly AnyCapability[]>(
  capabilities: Caps
): Effect.Effect<ReadonlyMap<string, number>, never, RequirementsOf<Caps>> =>
  Effect.gen(function* measureExampleResponses() {
    const invoke = yield* invokerFor(capabilities);

    const measured = yield* Effect.forEach(
      toGuide(capabilities).flatMap(({ example, measurable, name }) =>
        measurable && example !== undefined ? [{ example, name }] : []
      ),
      ({ example, name }) =>
        invoke(name, example).pipe(
          Effect.map((outcome) =>
            outcome.ok
              ? Option.match(
                  Schema.decodeUnknownOption(Schema.Json)(outcome.value),
                  {
                    onNone: () => [],
                    onSome: (value) => [[name, utf8Bytes(value)] as const],
                  }
                )
              : []
          )
        ),
      { concurrency: 4 }
    );

    return new Map(measured.flat());
  });
