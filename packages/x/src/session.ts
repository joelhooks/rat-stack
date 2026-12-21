import { Context, Option, Schema } from "effect";
import type { Effect } from "effect";

export const CallerId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._/@:-]{0,127}$/iu)
);

export const FleetSession = Schema.Struct({
  principalClass: Schema.Literal("shitrat-session"),
  principal: CallerId,
});

const validFleetSession = Schema.is(FleetSession);

export const fleetSession = (session: Option.Option<unknown>) =>
  Option.isSome(session) && validFleetSession(session.value)
    ? Option.some(session.value)
    : Option.none();

export class XSessions extends Context.Service<
  XSessions,
  {
    readonly find: (caller: string) => Effect.Effect<Option.Option<unknown>>;
  }
>()("@rat-stack/x/session/XSessions") {}
