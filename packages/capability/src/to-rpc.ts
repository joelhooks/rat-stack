// @effect-diagnostics anyUnknownInErrorContext:off unsafeEffectTypeAssertion:off missingEffectContext:off -- This projection erases each capability's schema and requirement types while building the heterogeneous RpcGroup and recovers them at its public boundary.
import type { Layer } from "effect";
import { Effect } from "effect";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";

import { CurrentSurface } from "./authorize.js";
import type { ContractOf, RequirementsOf } from "./contract.js";
import { addressOf, capabilityOf } from "./mount-address.js";
import type { Projectable } from "./mount-address.js";
import { toRpcGroup } from "./to-rpc-group.js";
import type { RpcsOf } from "./to-rpc-group.js";

type RpcContract<E> = E extends { readonly capability: unknown }
  ? E
  : ContractOf<E>;

export type ContractsOf<Caps extends readonly Projectable<"rpc">[]> = {
  readonly [K in keyof Caps]: RpcContract<Caps[K]>;
};

export interface RpcProjection<Caps extends readonly Projectable<"rpc">[]> {
  readonly group: RpcGroup.RpcGroup<RpcsOf<ContractsOf<Caps>>[number]>;
  readonly layer: Layer.Layer<
    Rpc.ToHandler<RpcsOf<ContractsOf<Caps>>[number]>,
    never,
    RequirementsOf<Caps>
  >;
}

export const toRpc = <const Caps extends readonly Projectable<"rpc">[]>(
  capabilities: Caps
): RpcProjection<Caps> => {
  const entries = [...capabilities];

  const contracts = entries.map((entry) =>
    "capability" in entry ? entry : entry.contract
  );

  // SAFETY: mapping preserves order and retains each mount or unmounted entry's original contract.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- projection boundary: map keeps capability order, so the array is ContractsOf<Caps>.
  const contractTuple = contracts as ContractsOf<Caps>;
  const { group } = toRpcGroup(contractTuple);

  const built = group.toLayer(
    Effect.gen(function* buildHandlers() {
      const context = yield* Effect.context<RequirementsOf<Caps>>();

      const handlers: Record<
        string,
        (
          // oxlint-disable-next-line anti-slop/no-unknown-parameters -- RpcGroup invokes this only after decoding the RPC payload schema.
          payload: unknown
        ) => Effect.Effect<unknown, unknown>
      > = {};

      for (const entry of entries) {
        const capability = capabilityOf(entry);

        // SAFETY: the server decodes this RPC's payload schema before dispatch, and the capability's requirements are included in RequirementsOf<Caps>.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- projection boundary erases the handler type; RequirementsOf<Caps> restores it.
        const run = capability.handler as (
          // oxlint-disable-next-line anti-slop/no-unknown-parameters -- RpcGroup invokes this only after decoding the RPC payload schema.
          input: unknown
        ) => Effect.Effect<unknown, unknown, RequirementsOf<Caps>>;

        handlers[addressOf(entry)] = (payload) =>
          run(payload).pipe(
            Effect.provideService(CurrentSurface, "rpc"),
            Effect.provideContext(context)
          );
      }

      // SAFETY: the loop uses the same address as the RPC group, and its handler dispatches through that contract's schema-backed RPC definition.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- This heterogeneous projection recovers the mapped handlers after the runtime name-indexed loop.
      return handlers as unknown as RpcGroup.HandlersFrom<
        RpcsOf<ContractsOf<Caps>>[number]
      >;
    })
  );

  // SAFETY: the group contains exactly the RPCs derived from the capability contracts, and the handlers capture but do not provide their requirements.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- projection boundary: the group holds exactly the RPCs derived from the contracts.
  const layer = built as RpcProjection<Caps>["layer"];

  return { group, layer };
};
