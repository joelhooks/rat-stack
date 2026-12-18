import { Data, Effect } from "effect";

import { Approval } from "./approval.js";
import {
  authorizeInput,
  Authorize,
  CurrentSurface,
  InvocationGrant,
} from "./authorize.js";
import type { AuthorizationSpec, AuthorizeService } from "./authorize.js";
import { CallWatch } from "./call-watch.js";
import type { Around } from "./call-watch.js";
import type {
  AnyCapability,
  AnyContract,
  Capability,
  InputOf,
  OutputOf,
  ContractFailureOf,
} from "./contract.js";

class CapabilityRecord extends Data.TaggedClass("Capability")<
  Omit<AnyCapability, "_tag">
> {}

export const implement = <
  ContractType extends AnyContract,
  Requirements = never,
>(
  contract: ContractType,
  handler: (
    input: InputOf<ContractType>["Type"]
  ) => Effect.Effect<
    OutputOf<ContractType>["Type"],
    ContractFailureOf<ContractType>["Type"],
    Requirements
  >
): Capability<ContractType, Requirements> => {
  const { authorization, name } = contract;

  const checkAuthorization = Effect.fnUntraced(function* checkAuthorization(
    spec: AuthorizationSpec,
    input: InputOf<ContractType>["Type"],
    extra?: AuthorizeService
  ) {
    const surface = yield* CurrentSurface;

    return yield* authorizeInput(extra ?? (yield* Authorize), {
      ...spec,
      capabilityName: name,
      input,
      surface,
    });
  });

  const implementationHandler = Effect.fnUntraced(
    function* implementationHandler(input: never) {
      const watch = yield* CallWatch;

      const run = Effect.gen(function* gatedHandler() {
        const current = yield* InvocationGrant;
        const grant = current?.capabilityName === name ? current : undefined;

        const check = Effect.gen(function* grants() {
          if (authorization !== undefined) {
            yield* checkAuthorization(authorization, input);
          }

          if (grant !== undefined) {
            yield* checkAuthorization(
              authorization ?? { action: name, policyClass: "invoke" },
              input,
              grant
            );
          }
        });

        yield* check;

        if (contract.needsApproval) {
          const approval = yield* Approval;
          yield* approval.approve(name, input);

          yield* check;
        }

        if (grant !== undefined) {
          yield* grant.onStart;

          return yield* handler(input).pipe(
            Effect.provideService(InvocationGrant, null)
          );
        }

        return yield* handler(input);
      });

      return yield* watch.around(contract, input, run);
    }
  );

  const capability = new CapabilityRecord({
    contract,
    handler: implementationHandler,
  });

  // SAFETY: the wrapper reads the same authorization and approval fields that determine the service requirements and typed failures of Capability.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The heterogeneous record erases its handler channels until the public generic type is restored.
  return capability as unknown as Capability<ContractType, Requirements>;
};

export type { Around } from "./call-watch.js";

export function aroundHandlers<const Caps extends readonly AnyCapability[]>(
  capabilities: Caps,
  around: Around
): Caps;
export function aroundHandlers<
  ContractType extends AnyContract,
  Requirements,
  ExtraRequirements = never,
>(
  capabilities: readonly [Capability<ContractType, Requirements>],
  around: Around<ContractFailureOf<ContractType>["Type"], ExtraRequirements>
): readonly [Capability<ContractType, Requirements | ExtraRequirements>];
export function aroundHandlers(
  capabilities: readonly AnyCapability[],
  around: Around<unknown, unknown>
): readonly AnyCapability[] {
  const wrapped = capabilities.map(
    ({ contract, handler }) =>
      new CapabilityRecord({
        contract,
        handler: (input: never) =>
          // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- The erased handler of a heterogeneous list; `Around` preserves whatever channels it has.
          around(contract, input, handler(input)),
      })
  );

  return wrapped;
}
