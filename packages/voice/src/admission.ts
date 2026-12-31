import { Clock, Effect, Schema } from "effect";

import { Call, VoiceConfig, Caller } from "./contracts.js";
import type { FaceTimeClaim } from "./contracts.js";
import { CallRefused } from "./errors.js";
import { VoiceTransport } from "./ports.js";

const strict = { onExcessProperty: "error" } as const;

const decodeCall = Schema.decodeUnknownEffect(Call, strict);

const decodeConfig = Schema.decodeUnknownEffect(VoiceConfig, strict);

export const claimBody = ({
  room,
  identity,
  caller,
  timestamp,
}: typeof FaceTimeClaim.Type) =>
  new TextEncoder().encode([room, identity, caller, timestamp].join("\n"));

const invalid = () => new CallRefused({ reason: "invalid" });

const prefixed = (value: string, prefix: string) =>
  value.length > prefix.length && value.startsWith(prefix);

export const admit = Effect.fn("Voice.admit")(function* admit(
  request: typeof Call.Type,
  options: typeof VoiceConfig.Type
) {
  const call = yield* decodeCall(request).pipe(Effect.mapError(invalid));
  const config = yield* decodeConfig(options).pipe(Effect.mapError(invalid));
  const { caller } = call;
  const transport = yield* VoiceTransport;

  if (!transport.connected()) {
    return yield* new CallRefused({ reason: "disconnected" });
  }

  if (
    Caller.guards.Guest(caller) ||
    (Caller.guards.Sip(caller) && caller.direction === "inbound")
  ) {
    return { call, config, verified: false };
  }

  const principal = Caller.guards.FaceTime(caller)
    ? caller.claim.caller
    : caller.caller;

  if (!config.allowlist.includes(principal)) {
    return yield* new CallRefused({ reason: "unverified" });
  }

  if (Caller.guards.FaceTime(caller)) {
    const now = yield* Clock.currentTimeMillis;
    const { bridge } = config;

    if (
      !bridge ||
      !prefixed(caller.claim.room, bridge.roomPrefix) ||
      !prefixed(caller.claim.identity, bridge.identityPrefix) ||
      call.room !== caller.claim.room ||
      Math.abs(now / 1000 - caller.claim.timestamp) > 120
    ) {
      return yield* invalid();
    }
  }

  const verified = yield* transport.verifyAndReserve(call);

  if (!verified || !transport.connected()) {
    return yield* new CallRefused({ reason: "unverified" });
  }

  return { call, config, verified };
});
