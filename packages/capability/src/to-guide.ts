import { Effect, Option, Schema } from "effect";

import type { AnyCapability, AnyContract } from "./contract.js";
import { guideMetadata } from "./guide-metadata.js";
import { inputJsonSchemaOf } from "./input-json-schema.js";
import { invokerFor } from "./to-code-mode.js";
import type { RequirementsOf } from "./to-toolkit.js";

export { firstClause } from "./guide-metadata.js";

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

export const guideEntry = (
  contract: AnyContract,
  options: GuideOptions = {}
): GuideEntry => {
  const { example, inputs, job, summary } = guideMetadata(
    contract,
    inputJsonSchemaOf(contract.input)
  );

  return {
    example,
    inputs,
    job,
    measurable:
      contract.guide.measure !== false &&
      contract.annotations.readOnly &&
      !contract.annotations.openWorld &&
      !contract.needsApproval &&
      contract.authorization === undefined,
    method: contract.http?.method ?? "POST",
    name: contract.name,
    path: `${options.prefix ?? ""}${contract.http?.path ?? `/${contract.name}`}`,
    summary,
  };
};

export const toGuide = (
  capabilities: readonly AnyCapability[],
  options: GuideOptions = {}
): readonly GuideEntry[] =>
  capabilities.map((capability) => guideEntry(capability.contract, options));

const decodeJson = Schema.decodeUnknownOption(Schema.Json);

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
              ? Option.match(decodeJson(outcome.value), {
                  onNone: () => [],
                  onSome: (value) => [[name, utf8Bytes(value)] as const],
                })
              : []
          )
        ),
      { concurrency: 4 }
    );

    return new Map(measured.flat());
  });
