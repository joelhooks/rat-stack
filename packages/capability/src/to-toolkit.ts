// @effect-diagnostics anyUnknownInErrorContext:off unsafeEffectTypeAssertion:off missingEffectContext:off -- A projection over a heterogeneous list of capabilities erases each one's error and requirement types at the boundary and recovers them for callers through `ToolsOf` / `RequirementsOf`. The three diagnostics above cannot distinguish that boundary from a leak, so they are off for this file only.
import type { Layer } from "effect";
import { Context, Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";

import { Authorize, CurrentSurface } from "./authorize.js";
import { failureSchemaOf } from "./contract.js";
import type {
  AnyCapability,
  FailureOf,
  InputOf,
  InputSchema,
  OutputOf,
  PlainSchema,
  RequirementsOf as CapabilityRequirementsOf,
} from "./contract.js";
import {
  addressOf,
  capabilityOf,
  checkMountSurface,
  checkUniqueAddresses,
} from "./mount-address.js";
import type { AddressOf, Projectable, Unmount } from "./mount-address.js";
import { emptyInputJsonSchema, hasNoInputFields } from "./tool-input-schema.js";
import { wireFailureSchema } from "./wire-failure.js";

const toolFor = <
  Name extends string,
  Input extends InputSchema,
  Output extends PlainSchema,
  Failure extends PlainSchema,
>(
  name: Name,
  description: string,
  input: Input,
  output: Output,
  failure: Failure,
  needsApproval: boolean
) =>
  Tool.make(name, {
    description,
    failure: wireFailureSchema(failure),
    needsApproval,
    parameters: input,
    success: output,
  });

export type ToolOf<C> = ReturnType<
  typeof toolFor<
    AddressOf<C>,
    InputOf<Unmount<C>>,
    OutputOf<Unmount<C>>,
    FailureOf<Unmount<C>>
  >
>;

export type ToolsOf<Caps extends readonly Projectable<"mcp">[]> = {
  readonly [C in Caps[number] as AddressOf<C>]: ToolOf<C>;
};

export type RequirementsOf<Caps extends readonly Projectable<"mcp">[]> =
  CapabilityRequirementsOf<Caps>;

export interface ToolkitProjection<Caps extends readonly Projectable<"mcp">[]> {
  readonly toolkit: Toolkit.Toolkit<ToolsOf<Caps>>;
  readonly layer: Layer.Layer<
    Tool.HandlersFor<ToolsOf<Caps>>,
    never,
    RequirementsOf<Caps>
  >;
}

const emptyInputTool = (
  name: string,
  contract: AnyCapability["contract"]
): Tool.Any =>
  Tool.dynamic(name, {
    description: contract.description,
    failure: wireFailureSchema(failureSchemaOf(contract)),
    needsApproval: contract.needsApproval,
    parameters: emptyInputJsonSchema,
    success: contract.output,
  });

const toTool = (entry: Projectable<"mcp">) => {
  const { contract } = capabilityOf(entry);
  const name = addressOf(entry);

  const tool = hasNoInputFields(contract)
    ? emptyInputTool(name, contract)
    : toolFor(
        name,
        contract.description,
        contract.input,
        contract.output,
        failureSchemaOf(contract),
        contract.needsApproval
      );

  return tool
    .annotate(Tool.Readonly, contract.annotations.readOnly)
    .annotate(Tool.Destructive, contract.annotations.destructive)
    .annotate(Tool.Idempotent, contract.annotations.idempotent)
    .annotate(Tool.OpenWorld, contract.annotations.openWorld)
    .annotate(Tool.Strict, contract.annotations.strict);
};

const projectToolkit = <const Caps extends readonly Projectable<"mcp">[]>(
  capabilities: Caps,
  requestPolicy: boolean
): ToolkitProjection<Caps> => {
  const entries = [...capabilities];

  if (checkMountSurface("mcp", entries)) {
    checkUniqueAddresses(entries.map(addressOf));
  }

  const made: unknown = Toolkit.make(...entries.map(toTool));
  // SAFETY: `Toolkit.make` is variadic over a tuple of tools; the tuple type is recovered by `ToolsOf<Caps>`, which `map` over the runtime array cannot carry. One cast at this boundary keeps every caller fully typed.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- projection boundary recovers the tool tuple type that map cannot carry.
  const toolkit = made as Toolkit.Toolkit<ToolsOf<Caps>>;

  const layer = toolkit.toLayer(
    Effect.gen(function* buildHandlers() {
      const context = yield* Effect.context<RequirementsOf<Caps>>();

      const provide = <A, E>(run: Effect.Effect<A, E, RequirementsOf<Caps>>) =>
        requestPolicy
          ? Effect.updateContext(run, (active: Context.Context<never>) =>
              Context.mergeAll(active, context, Context.pick(Authorize)(active))
            )
          : Effect.provideContext(run, context);

      const handlers: Record<
        string,
        // oxlint-disable-next-line anti-slop/no-unknown-parameters -- The toolkit decodes each tool's parameters before calling; this record erases them because a loop cannot name each capability.
        (parameters: unknown) => Effect.Effect<unknown, unknown>
      > = {};

      for (const entry of entries) {
        const capability = capabilityOf(entry);

        // SAFETY: `Any` erased this capability's requirements to `unknown`; they are a subset of `RequirementsOf<Caps>`, which `context` carries.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- projection boundary erases the handler type; RequirementsOf<Caps> restores it.
        const run = capability.handler as (
          // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Toolkit decodes the tool parameters schema before calling this handler.
          input: unknown
        ) => Effect.Effect<unknown, unknown, RequirementsOf<Caps>>;

        const decodeEmptyInput = Schema.decodeUnknownEffect(
          capability.contract.input
        );

        handlers[addressOf(entry)] = hasNoInputFields(capability.contract)
          ? (parameters) =>
              decodeEmptyInput(parameters).pipe(
                Effect.orDie,
                Effect.flatMap(run),
                Effect.provideService(CurrentSurface, "mcp"),
                provide
              )
          : (parameters) =>
              run(parameters).pipe(
                Effect.provideService(CurrentSurface, "mcp"),
                provide
              );
      }

      // SAFETY: same boundary as the toolkit cast: the record is keyed by the exposed tool names, which is exactly `HandlersFrom<ToolsOf<Caps>>`.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- projection boundary: the record keyed by capability names is HandlersFrom<ToolsOf<Caps>>.
      return handlers as unknown as Toolkit.HandlersFrom<ToolsOf<Caps>>;
    })
  );

  return { layer, toolkit };
};

export const toToolkit = <const Caps extends readonly Projectable<"mcp">[]>(
  capabilities: Caps
): ToolkitProjection<Caps> => projectToolkit(capabilities, false);

export const toRequestToolkit = <
  const Caps extends readonly Projectable<"mcp">[],
>(
  capabilities: Caps
): ToolkitProjection<Caps> => projectToolkit(capabilities, true);
