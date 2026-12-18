import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { failureSchemaOf } from "./contract.js";
import type {
  AnyCapability,
  AnyContract,
  FailureOf,
  InputOf,
  OutputOf,
} from "./contract.js";
import {
  addressOf,
  checkMountSurface,
  checkUniqueAddresses,
} from "./mount-address.js";
import type { AddressOf, Mount, Unmount } from "./mount-address.js";
import { wireFailureSchema } from "./wire-failure.js";

export type RpcOf<Value> = Value extends
  | AnyCapability
  | AnyContract
  | Mount<"rpc">
  ? ReturnType<
      typeof Rpc.make<
        AddressOf<Value>,
        InputOf<Unmount<Value>>,
        OutputOf<Unmount<Value>>,
        FailureOf<Unmount<Value>>
      >
    >
  : never;

export type RpcsOf<Values extends readonly unknown[]> = {
  readonly [K in keyof Values]: RpcOf<Values[K]>;
};

type RpcEntry = AnyContract | Mount<"rpc">;

export interface RpcGroupProjection<Contracts extends readonly RpcEntry[]> {
  readonly group: RpcGroup.RpcGroup<RpcsOf<Contracts>[number]>;
}

const rpcFor = (entry: RpcEntry) => {
  const contract = "capability" in entry ? entry.capability.contract : entry;

  return Rpc.make(addressOf(entry), {
    error: wireFailureSchema(failureSchemaOf(contract)),
    payload: contract.input,
    success: contract.output,
  });
};

export const toRpcGroup = <const Contracts extends readonly RpcEntry[]>(
  contracts: Contracts
): RpcGroupProjection<Contracts> => {
  if (checkMountSurface("rpc", contracts)) {
    checkUniqueAddresses(contracts.map(addressOf));
  }

  const rpcGroup: unknown = RpcGroup.make(...contracts.map(rpcFor));

  // SAFETY: each RPC is built from the entry's address and original contract schemas, which is exactly the mapped tuple represented by RpcsOf<Contracts>.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- projection boundary: each RPC is built from its contract, which is RpcsOf<Contracts>.
  const group = rpcGroup as RpcGroup.RpcGroup<RpcsOf<Contracts>[number]>;

  return { group };
};
