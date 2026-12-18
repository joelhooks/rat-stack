import { Predicate } from "effect";

import type { AnyCapability } from "./contract.js";
import {
  checkGuestPaths,
  checkHttpRoutes,
  checkMountLength,
  checkMountSegment,
  checkUniqueAddresses,
  mountHttpRoute,
} from "./mount-address.js";
import type { Mount, MountSurface } from "./mount-address.js";

type Action = string | AnyCapability;

type Selection<A extends Action> =
  | A
  | { readonly action: A; readonly httpPath: `/${string}` };

type Picks<A extends Action = Action> = Readonly<Record<string, Selection<A>>>;

interface CartridgePick {
  readonly capabilities: readonly AnyCapability[];
  readonly picks: Picks;
  readonly surfaces: readonly MountSurface[];
}

type Slots = Readonly<Record<string, CartridgePick>>;

export const cartridge = <const Caps extends readonly AnyCapability[]>(
  capabilities: Caps
) => ({
  pick: <
    const Selected extends Picks<
      Caps[number]["contract"]["name"] | AnyCapability
    >,
    const Surfaces extends readonly MountSurface[],
  >(
    picks: Selected,
    surfaces: Surfaces
  ) => ({
    capabilities,
    picks,
    surfaces,
  }),
});

type ActionOf<P> = P extends { readonly action: infer A } ? A : P;

type Named<C, Name> = C extends AnyCapability
  ? Name extends C["contract"]["name"]
    ? C
    : never
  : never;

type SelectedCapability<Slot extends CartridgePick, A> = A extends AnyCapability
  ? A
  : Named<Slot["capabilities"][number], A>;

type OwnerAllows<
  C extends AnyCapability,
  S extends MountSurface,
> = C["contract"]["authorization"] extends {
  readonly surfaces: readonly (infer OwnerSurface)[];
}
  ? S extends OwnerSurface
    ? C
    : never
  : C;

type Allowed<C, S extends MountSurface> = C extends AnyCapability
  ? OwnerAllows<C, S>
  : never;

type Namespace<
  Slot extends CartridgePick,
  Key extends string,
  S extends MountSurface,
> = {
  [Leaf in keyof Slot["picks"] & string]: Mount<
    S,
    Allowed<SelectedCapability<Slot, ActionOf<Slot["picks"][Leaf]>>, S>,
    S extends "code-mode" ? `${Key}.${Leaf}` : `${Key}__${Leaf}`
  >;
}[keyof Slot["picks"] & string];

type Visible<M> = M extends { readonly capability: never } ? never : M;

type Mounted<Plan extends Slots, S extends MountSurface> = {
  [K in keyof Plan & string]: S extends Plan[K]["surfaces"][number]
    ? Visible<Namespace<Plan[K], K, S>>
    : never;
}[keyof Plan & string];

interface MountView<M extends Mount<MountSurface>> {
  readonly entries: readonly M[];
  readonly names: ReadonlyMap<M["name"], M["capability"]["contract"]["name"]>;
}

export interface CartridgePlan<Plan extends Slots> {
  readonly mcp: MountView<Mounted<Plan, "mcp">>;
  readonly http: MountView<Mounted<Plan, "http">>;
  readonly rpc: MountView<Mounted<Plan, "rpc">>;
  readonly codeMode: MountView<Mounted<Plan, "code-mode">>;
}

const view = <M extends Mount<MountSurface>>(
  entries: readonly M[]
): MountView<M> =>
  Object.freeze({
    entries: Object.freeze(entries),
    names: new Map(
      entries.map(({ name, capability }) => [name, capability.contract.name])
    ),
  });

const resolve = (slot: CartridgePick, address: string, action: Action) => {
  if (!Predicate.isString(action)) {
    return action;
  }

  const [capability, duplicate] = slot.capabilities.filter(
    ({ contract }) => contract.name === action
  );

  if (capability === undefined || duplicate !== undefined) {
    const problem = capability === undefined ? "missing" : "ambiguous";
    throw new RangeError(
      `Mount ${address} cannot resolve owner action ${action} (${problem}). A pick must resolve to exactly one capability. Fix: select a unique owner name or supply the capability in \`pick\`.`
    );
  }

  return capability;
};

export function composeCartridges<const Plan extends Slots>(
  slots: Plan
): CartridgePlan<Plan>;
export function composeCartridges(slots: Slots) {
  const mcp: Mount<"mcp">[] = [];
  const http: Mount<"http">[] = [];
  const rpc: Mount<"rpc">[] = [];
  const codeMode: Mount<"code-mode">[] = [];

  for (const [key, slot] of Object.entries(slots)) {
    checkMountSegment(key);

    for (const [leaf, selection] of Object.entries(slot.picks)) {
      checkMountSegment(leaf);

      const name = `${key}__${leaf}`;
      checkMountLength(name);

      const configured =
        !Predicate.isString(selection) && "action" in selection;

      const capability = resolve(
        slot,
        name,
        configured ? selection.action : selection
      );

      const owner = capability.contract.authorization?.surfaces;

      const permits = (surface: MountSurface) =>
        slot.surfaces.includes(surface) && (owner?.includes(surface) ?? true);

      if (permits("mcp")) {
        mcp.push(
          Object.freeze({ capability, name, route: undefined, surface: "mcp" })
        );
      }

      if (permits("rpc")) {
        rpc.push(
          Object.freeze({ capability, name, route: undefined, surface: "rpc" })
        );
      }

      if (permits("http")) {
        const route = mountHttpRoute(
          name,
          capability.contract,
          configured ? selection.httpPath : undefined
        );

        http.push(Object.freeze({ capability, name, route, surface: "http" }));
      }

      if (permits("code-mode")) {
        codeMode.push(
          Object.freeze({
            capability,
            name: `${key}.${leaf}`,
            route: undefined,
            surface: "code-mode",
          })
        );
      }
    }
  }

  for (const surface of [mcp, http, rpc]) {
    checkUniqueAddresses(surface.map(({ name }) => name));
  }

  checkGuestPaths(codeMode.map(({ name }) => name));
  checkHttpRoutes(http.map(({ route }) => route));

  return Object.freeze({
    mcp: view(mcp),
    http: view(http),
    rpc: view(rpc),
    codeMode: view(codeMode),
  });
}
