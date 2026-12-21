import { Context, Effect, Result, Schema } from "effect";

import { AuthorizationDenied, authorizeInput } from "./authorize.js";
import type { AuthorizationSpec, AuthorizeService } from "./authorize.js";
import { capabilityOf, checkMountSurface } from "./mount-address.js";
import type { MountSurface, Projectable } from "./mount-address.js";

type CallerSurface = Exclude<MountSurface, "rpc">;

export interface CallerAuthority {
  readonly caller: string;
  readonly policy: AuthorizeService;
  readonly witnesses: (
    request: AuthorizationSpec & {
      readonly capabilityName: string;
      readonly surface: CallerSurface;
    }
  ) => Effect.Effect<readonly Schema.Json[]>;
}

export const CurrentCaller = Context.Reference<string | null>(
  "@rat-stack/capability/caller-view/CurrentCaller",
  { defaultValue: () => null }
);

export type CallerHeaders = Readonly<Record<string, string | undefined>>;

export type AuthenticateCaller<R = never> = (
  headers: CallerHeaders
) => Effect.Effect<CallerAuthority | undefined, never, R>;

const eligible = Effect.fn("CallerView.check")(function* eligible(
  caller: CallerAuthority,
  surface: CallerSurface,
  entry: Projectable<CallerSurface>
) {
  const { authorization, input, name } = capabilityOf(entry).contract;

  if (authorization === undefined) {
    yield* Effect.annotateCurrentSpan("reason", "unclassified");

    return yield* AuthorizationDenied.refusal(name, "forbidden");
  }

  if (authorization.surfaces?.includes(surface) === false) {
    yield* Effect.annotateCurrentSpan("reason", "surface-excluded");

    return yield* AuthorizationDenied.refusal(name, "forbidden");
  }

  const request = { ...authorization, capabilityName: name, surface };
  const candidates = yield* caller.witnesses(request);

  const decode = Schema.decodeUnknownEffect(input, {
    onExcessProperty: "error",
  });

  let reason = "no-witness";
  let verdict: AuthorizationDenied["verdict"] = "forbidden";

  for (const candidate of candidates) {
    const decoded = yield* Effect.result(decode(candidate));

    if (Result.isFailure(decoded)) {
      reason = "invalid-witness";
      continue;
    }

    const admission = yield* Effect.result(
      authorizeInput(caller.policy, { ...request, input: decoded.success })
    );

    if (Result.isSuccess(admission)) {
      yield* Effect.annotateCurrentSpan("reason", "eligible");

      return yield* Effect.void;
    }

    ({ verdict } = admission.failure);
    reason = verdict;
  }

  yield* Effect.annotateCurrentSpan("reason", reason);

  return yield* AuthorizationDenied.refusal(name, verdict);
});

export const callerView = Effect.fn("CallerView.select")(function* callerView<
  const S extends CallerSurface,
  const Entry extends Projectable<NoInfer<S>>,
>(caller: CallerAuthority, surface: S, entries: readonly Entry[]) {
  checkMountSurface(surface, entries);

  return yield* Effect.filter<Entry, never, never>((entry) =>
    Effect.isSuccess(eligible(caller, surface, entry))
  )(entries);
});
