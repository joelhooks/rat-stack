import { AuthorizationDenied } from "@rat-stack/capability/authorize";
import {
  callerCodeMode,
  toCallerMcp,
} from "@rat-stack/capability/caller-surfaces";
import type {
  CallerAuthority,
  CallerHeaders,
} from "@rat-stack/capability/caller-surfaces";
import { implement } from "@rat-stack/capability/implement";
import { Effect, Layer, Option, Schema } from "effect";

import {
  iphoneAccessibilityTreeContract,
  iphoneCurrentAppContract,
  iphoneReadAuthorization,
  iphoneScreenshotContract,
} from "./contracts.js";
import {
  accessibilityTree,
  currentApp,
  IphoneSessions,
  screenshot,
  ShitRatSession,
} from "./reads.js";

export {
  IphoneAudit,
  IphoneAuditRecord,
  IphoneSessions,
  ShitRatSession,
} from "./reads.js";

export {
  iphoneAccessibilityTreeContract,
  iphoneCurrentAppContract,
  iphoneScreenshotContract,
} from "./contracts.js";

const entries = [
  implement(iphoneScreenshotContract, screenshot),
  implement(iphoneAccessibilityTreeContract, accessibilityTree),
  implement(iphoneCurrentAppContract, currentApp),
] as const;

export type AuthenticateIphoneCaller = (
  headers: CallerHeaders
) => Effect.Effect<string | undefined>;

const validSession = Schema.is(ShitRatSession);

const isReader = (identity: Option.Option<unknown>) =>
  Option.isSome(identity) && validSession(identity.value);

const callerAuthority = (authenticate: AuthenticateIphoneCaller) =>
  Effect.fnUntraced(function* authenticateIphone(
    headers: CallerHeaders
  ): Effect.fn.Return<CallerAuthority | undefined, never, IphoneSessions> {
    const caller = yield* authenticate(headers);

    if (caller === undefined) {
      return undefined;
    }

    const sessions = yield* IphoneSessions;

    const identity = yield* sessions
      .find(caller)
      .pipe(Effect.withTracerEnabled(false));

    if (!isReader(identity)) {
      return undefined;
    }

    return {
      caller,
      policy: {
        authorize: Effect.fn("Iphone.authorize")(function* authorize(request) {
          const active = yield* sessions
            .find(caller)
            .pipe(Effect.withTracerEnabled(false));

          const allowed =
            isReader(active) &&
            request.action === iphoneReadAuthorization.action &&
            request.policyClass === "invoke" &&
            entries.some(
              ({ contract }) => contract.name === request.capabilityName
            );

          if (!allowed) {
            return yield* AuthorizationDenied.refusal(
              request.capabilityName,
              "forbidden"
            );
          }

          return yield* Effect.void;
        }),
      },
      witnesses: () => Effect.succeed([{}]),
    };
  });

type McpReads = ReturnType<typeof toCallerMcp<typeof entries, never>>;

export interface IphoneReadSurfaces {
  readonly mcp: Layer.Layer<
    Layer.Success<McpReads>,
    Layer.Error<McpReads>,
    Layer.Services<McpReads> | IphoneSessions
  >;
  readonly codeMode: ReturnType<
    typeof callerCodeMode<typeof entries, IphoneSessions>
  >;
}

export const iphoneReadSurfaces = (
  authenticate: AuthenticateIphoneCaller
): IphoneReadSurfaces => {
  const authority = callerAuthority(authenticate);

  return {
    mcp: Layer.unwrap(
      Effect.gen(function* buildIphoneMcp() {
        const sessions = yield* IphoneSessions;

        return toCallerMcp(entries, (headers) =>
          Effect.provideService(authority(headers), IphoneSessions, sessions)
        );
      })
    ),
    codeMode: callerCodeMode(entries, authority),
  };
};
