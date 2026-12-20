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
  launchApp,
  pressButton,
  restoreForeground,
  tapElement,
} from "./acts.js";
import {
  iphoneAccessibilityTreeContract,
  iphoneCurrentAppContract,
  iphoneLaunchAppContract,
  iphonePersonLocationContract,
  iphonePressButtonContract,
  iphoneRestoreForegroundContract,
  iphoneScreenshotContract,
  iphoneTapElementContract,
} from "./contracts.js";
import {
  accessibilityTree,
  currentApp,
  IphoneSessions,
  personLocation,
  screenshot,
  ShitRatSession,
} from "./reads.js";
import { iphoneReadTracing } from "./tracing.js";

export {
  IphoneAudit,
  IphoneAuditRecord,
  IphoneSession,
  IphoneSessions,
  ShitRatSession,
} from "./reads.js";

export {
  iphoneAccessibilityTreeContract,
  iphoneCurrentAppContract,
  iphoneLaunchAppContract,
  iphonePersonLocationContract,
  iphonePressButtonContract,
  iphoneRestoreForegroundContract,
  iphoneScreenshotContract,
  iphoneTapElementContract,
} from "./contracts.js";

const readEntries = [
  implement(iphoneScreenshotContract, screenshot),
  implement(iphoneAccessibilityTreeContract, accessibilityTree),
  implement(iphoneCurrentAppContract, currentApp),
] as const;

const fullEntries = [
  ...readEntries,
  implement(iphoneLaunchAppContract, launchApp),
  implement(iphoneTapElementContract, tapElement),
  implement(iphonePressButtonContract, pressButton),
  implement(iphoneRestoreForegroundContract, restoreForeground),
  implement(iphonePersonLocationContract, personLocation),
] as const;

type Entries = typeof fullEntries | typeof readEntries;

export type AuthenticateIphoneCaller = (
  headers: CallerHeaders
) => Effect.Effect<string | undefined>;

const validSession = Schema.is(ShitRatSession);

const isReader = (identity: Option.Option<unknown>) =>
  Option.isSome(identity) && validSession(identity.value);

const discoveryInputs = new Map<string, Schema.Json>([
  [iphoneLaunchAppContract.name, { app: "discovery" }],
  [iphoneTapElementContract.name, { kind: "Button", label: "discovery" }],
  [iphonePressButtonContract.name, { button: "home" }],
]);

const callerAuthority = (
  authenticate: AuthenticateIphoneCaller,
  entries: Entries
) =>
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

    if (Option.isNone(identity) || !validSession(identity.value)) {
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
            request.policyClass === "invoke" &&
            entries.some(
              ({ contract }) =>
                contract.name === request.capabilityName &&
                contract.authorization?.action === request.action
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
      witnesses: ({ capabilityName }) =>
        Effect.succeed([
          capabilityName === iphonePersonLocationContract.name
            ? { personId: identity.value.person }
            : (discoveryInputs.get(capabilityName) ?? {}),
        ]),
    };
  });

type McpMount<C extends Entries> = ReturnType<typeof toCallerMcp<C, never>>;

export interface IphoneSurfaces<C extends Entries = typeof fullEntries> {
  readonly mcp: <A, E, R>(
    server: Layer.Layer<A, E, R>
  ) => Layer.Layer<
    Layer.Success<McpMount<C>>,
    E,
    Exclude<Layer.Services<McpMount<C>> | IphoneSessions, A> | R
  >;
  readonly codeMode: ReturnType<typeof callerCodeMode<C, IphoneSessions>>;
}

const projectIphone = <C extends Entries>(
  entries: C,
  authenticate: AuthenticateIphoneCaller
): IphoneSurfaces<C> => {
  const authority = callerAuthority(authenticate, entries);
  const codeMode = callerCodeMode(entries, authority);

  return {
    mcp: (server) =>
      Layer.unwrap(
        Effect.gen(function* buildIphoneMcp() {
          const sessions = yield* IphoneSessions;

          return toCallerMcp(entries, (headers) =>
            Effect.provideService(authority(headers), IphoneSessions, sessions)
          );
        })
      ).pipe(Layer.provide(server), Layer.provide(iphoneReadTracing)),
    codeMode: {
      ...codeMode,
      execute: Effect.fnUntraced(function* executeIphone(
        headers: CallerHeaders,
        input: Parameters<typeof codeMode.execute>[1]
      ) {
        return yield* codeMode
          .execute(headers, input)
          .pipe(Effect.provide(iphoneReadTracing));
      }),
    },
  };
};

export type IphoneReadSurfaces = IphoneSurfaces<typeof readEntries>;

export const iphoneReadSurfaces = (
  authenticate: AuthenticateIphoneCaller
): IphoneReadSurfaces => projectIphone(readEntries, authenticate);

export const iphoneSurfaces = (
  authenticate: AuthenticateIphoneCaller
): IphoneSurfaces => projectIphone(fullEntries, authenticate);
