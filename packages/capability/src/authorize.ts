import { Context, Effect, Layer } from "effect";

import type { SurfaceKind } from "./authority-matrix.js";
import { AuthorizationDenied } from "./authorization-denied.js";

export { AuthorizationDenied } from "./authorization-denied.js";

export interface AuthorizationSpec {
  readonly action: string;
  readonly policyClass: "invoke" | "policy-admin";
  readonly surfaces?: readonly (typeof SurfaceKind.Type)[];
}

export interface AuthorizationRequest extends AuthorizationSpec {
  readonly capabilityName: string;
  readonly input: unknown;
  readonly surface: typeof SurfaceKind.Type;
}

export interface AuthorizeService {
  readonly authorize: (
    request: AuthorizationRequest
  ) => Effect.Effect<void, AuthorizationDenied>;
}

export const authorizeInput = Effect.fnUntraced(function* authorizeInput(
  policy: AuthorizeService,
  request: AuthorizationRequest
) {
  const { capabilityName, surface, surfaces } = request;

  if (surfaces !== undefined && !surfaces.includes(surface)) {
    return yield* AuthorizationDenied.refusal(capabilityName, "forbidden");
  }

  return yield* policy
    .authorize(request)
    .pipe(
      Effect.mapError(({ verdict }) =>
        AuthorizationDenied.refusal(capabilityName, verdict)
      )
    );
});

export const InvocationGrant = Context.Reference<
  | (AuthorizeService & {
      readonly capabilityName: string;
      readonly onStart: Effect.Effect<void>;
    })
  | null
>("@rat-stack/capability/InvocationGrant", { defaultValue: () => null });

export const CurrentSurface = Context.Reference<typeof SurfaceKind.Type>(
  "@rat-stack/capability/CurrentSurface",
  { defaultValue: () => "session" }
);

export class Authorize extends Context.Service<Authorize, AuthorizeService>()(
  "@rat-stack/capability/authorize"
) {
  static readonly denyAll = Layer.succeed(
    Authorize,
    Authorize.of({
      authorize: Effect.fn("Authorize.authorize")(({ capabilityName }) =>
        Effect.fail(AuthorizationDenied.refusal(capabilityName, "forbidden"))
      ),
    })
  );

  static readonly failClosedUnknown = Layer.succeed(
    Authorize,
    Authorize.of({
      authorize: Effect.fn("Authorize.authorize")(({ capabilityName }) =>
        Effect.fail(
          AuthorizationDenied.refusal(capabilityName, "unknown-fail-closed")
        )
      ),
    })
  );

  static readonly allowAll = Layer.succeed(
    Authorize,
    Authorize.of({
      authorize: Effect.fn("Authorize.authorize")(() => Effect.void),
    })
  );
}
