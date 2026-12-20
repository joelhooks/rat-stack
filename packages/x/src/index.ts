import { AuthorizationDenied } from "@rat-stack/capability/authorize";
import { CallWatch } from "@rat-stack/capability/call-watch";
import {
  callerCodeMode,
  toCallerMcp,
} from "@rat-stack/capability/caller-surfaces";
import type {
  CallerAuthority,
  CallerHeaders,
} from "@rat-stack/capability/caller-surfaces";
import { aroundHandlers, implement } from "@rat-stack/capability/implement";
import { Effect, Layer, Option, Schema } from "effect";

import {
  xPostContract,
  xPostsContract,
  xReadAuthorization,
  xReceptionContract,
  xSearchContract,
  xThreadContract,
  xTrendsContract,
  xUserContract,
} from "./contracts.js";
import { contentSafe, quiet, xReadTracing } from "./privacy.js";
import {
  xPost,
  xPosts,
  xReception,
  xSearch,
  xThread,
  xTrends,
  xUser,
} from "./reads.js";
import { CallerId, fleetSession, XSessions } from "./session.js";

export { PacingEvent, XAudit, XAuditRecord } from "./audit.js";

export { FleetSession, XSessions } from "./session.js";

export { PacingBudget, xPacingLayer } from "./pacing.js";

export {
  xPostContract,
  xPostsContract,
  xReceptionContract,
  xSearchContract,
  xThreadContract,
  xTrendsContract,
  xUserContract,
} from "./contracts.js";

const entries = aroundHandlers(
  [
    implement(xUserContract, xUser),
    implement(xPostsContract, xPosts),
    implement(xPostContract, xPost),
    implement(xReceptionContract, xReception),
    implement(xSearchContract, xSearch),
    implement(xThreadContract, xThread),
    implement(xTrendsContract, xTrends),
  ] as const,
  (_contract, _input, run) =>
    Effect.provideService(run, CallWatch, CallWatch.defaultValue())
);

const witnesses = new Map<string, Schema.Json>([
  [xUserContract.name, { handle: "synthetic" }],
  [xPostsContract.name, { userId: "1", since: 0 }],
  [xPostContract.name, { id: "1" }],
  [xReceptionContract.name, { id: "1", domain: "example.test", since: 0 }],
  [xSearchContract.name, { query: "synthetic", since: 0 }],
  [xThreadContract.name, { id: "1", since: 0 }],
  [xTrendsContract.name, { location: "worldwide" }],
]);

export type AuthenticateXCaller = (
  headers: CallerHeaders
) => Effect.Effect<string | undefined>;

const validCaller = Schema.is(CallerId);

const callerAuthority = (authenticate: AuthenticateXCaller) =>
  Effect.fnUntraced(function* authenticateX(
    headers: CallerHeaders
  ): Effect.fn.Return<CallerAuthority | undefined, never, XSessions> {
    const caller = yield* authenticate(headers).pipe(
      quiet,
      Effect.catchDefect(() => Effect.void)
    );

    if (caller === undefined || !validCaller(caller) || !contentSafe(caller)) {
      return undefined;
    }

    const sessions = yield* XSessions;

    const find = sessions.find(caller).pipe(
      quiet,
      Effect.catchDefect(() => Effect.succeedNone),
      Effect.map(fleetSession)
    );

    const session = yield* find;

    if (Option.isNone(session)) {
      return undefined;
    }

    return {
      caller,
      policy: {
        authorize: Effect.fnUntraced(function* authorize(request) {
          const active = yield* find;

          if (
            Option.isNone(active) ||
            active.value.principal !== session.value.principal ||
            request.action !== xReadAuthorization.action ||
            request.policyClass !== "invoke" ||
            !witnesses.has(request.capabilityName)
          ) {
            return yield* AuthorizationDenied.refusal(
              request.capabilityName,
              "forbidden"
            );
          }

          return yield* Effect.void;
        }),
      },
      witnesses: ({ capabilityName }) => {
        const witness = witnesses.get(capabilityName);

        return Effect.succeed(witness === undefined ? [] : [witness]);
      },
    };
  });

type McpReads = ReturnType<typeof toCallerMcp<typeof entries, never>>;

export interface XReadSurfaces {
  readonly mcp: <A, E, R>(
    server: Layer.Layer<A, E, R>
  ) => Layer.Layer<
    Layer.Success<McpReads>,
    E,
    Exclude<Layer.Services<McpReads> | XSessions, A> | R
  >;
  readonly codeMode: ReturnType<
    typeof callerCodeMode<typeof entries, XSessions>
  >;
}

export const xReadSurfaces = (
  authenticate: AuthenticateXCaller
): XReadSurfaces => {
  const authority = callerAuthority(authenticate);
  const codeMode = callerCodeMode(entries, authority);

  return {
    mcp: (server) =>
      Layer.unwrap(
        Effect.gen(function* buildXMcp() {
          const sessions = yield* XSessions;

          return toCallerMcp(entries, (headers) =>
            Effect.provideService(authority(headers), XSessions, sessions)
          );
        })
      ).pipe(Layer.provide(server), Layer.provide(xReadTracing)),
    codeMode: {
      ...codeMode,
      execute: Effect.fnUntraced(function* executeX(
        headers: CallerHeaders,
        input: Parameters<typeof codeMode.execute>[1]
      ) {
        return yield* codeMode
          .execute(headers, input)
          .pipe(Effect.provide(xReadTracing));
      }),
    },
  };
};
