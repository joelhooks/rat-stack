import { Schema } from "effect";

const positive = Schema.Int.check(Schema.isGreaterThan(0));

const fraction = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: 1 })
);

const field = Schema.NonEmptyString.check(Schema.isPattern(/^[!-~]+$/u));

export const FaceTimeClaim = Schema.Struct({
  room: field.check(Schema.isPattern(/^facetime-.+$/u)),
  identity: field.check(Schema.isPattern(/^facetime-bridge-.+$/u)),
  caller: field,
  timestamp: Schema.Natural,
  signature: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});

export const Caller = Schema.TaggedUnion({
  Guest: {},
  Sip: { caller: field, direction: Schema.Literals(["inbound", "outbound"]) },
  WebRtc: { caller: field },
  FaceTime: { claim: FaceTimeClaim },
});

export const Call = Schema.Struct({
  room: field,
  connection: field.check(Schema.isMaxLength(128)),
  caller: Caller,
});

export const TtsProfile = Schema.Union([
  Schema.Struct({
    model: Schema.Literal("eleven_v4_turbo"),
    stability: fraction,
  }),
  Schema.Struct({ model: Schema.Literal("eleven_flash_v2_5") }),
  Schema.Struct({ model: Schema.Literal("inworld_tts2_flash") }),
  Schema.Struct({ model: Schema.Literal("fish_drama3_int4") }),
]);

export const SttProfile = Schema.Union([
  Schema.Struct({
    model: Schema.Literal("flux"),
    eagerEotThreshold: fraction,
    eotThreshold: fraction,
  }).check(
    Schema.makeFilter(
      ({ eagerEotThreshold, eotThreshold }) =>
        eagerEotThreshold > 0 && eagerEotThreshold < eotThreshold
    )
  ),
  Schema.Struct({
    model: Schema.Literal("nova-3"),
    turnDetector: Schema.Literal("local"),
  }),
]);

export const VoiceConfig = Schema.Struct({
  allowlist: Schema.Array(field),
  debounceMs: Schema.Natural,
  recallTtlMs: positive,
  maxPendingBatches: positive,
  affectTtlMs: positive.check(Schema.isLessThanOrEqualTo(3000)),
  stt: SttProfile,
  tts: TtsProfile,
});

export const Expression = Schema.Literals(["laugh", "sigh", "whisper"]);

export const AffectKind = Schema.Literals([
  "listening",
  "thinking",
  "speaking",
  "barge_in",
  ...Expression.literals,
]);

const affectBytes = (value: typeof AffectFields.Type) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

const AffectFields = Schema.Struct({
  v: Schema.Literal(1),
  to: field,
  n: positive,
  kind: AffectKind,
  ttl_ms: VoiceConfig.fields.affectTtlMs,
});

export const RatAffectPacket = AffectFields.check(
  Schema.makeFilter((packet) => affectBytes(packet) <= 400)
);

const AffectWire = Schema.String.check(
  Schema.makeFilter((wire) => new TextEncoder().encode(wire).byteLength <= 400)
).pipe(Schema.decodeTo(Schema.fromJsonString(RatAffectPacket)));

export const decodeAffect = Schema.decodeUnknownOption(AffectWire, {
  onExcessProperty: "error",
});

export const TimedWord = Schema.Struct({
  text: Schema.String,
  startTime: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  endTime: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
}).check(Schema.makeFilter(({ startTime, endTime }) => endTime >= startTime));

export const Transcript = Schema.Struct({
  event: Schema.Literals(["interim", "eager", "resumed", "final"]),
  text: Schema.String,
});

export const AudioFrame = Schema.Struct({
  audio: Schema.Uint8Array,
  words: Schema.Array(TimedWord),
});

export const MediaBatch = Schema.Struct({
  audio: Schema.Uint8Array,
  lips: Schema.optionalKey(Schema.Uint8Array),
  expressions: Schema.Array(Expression),
});

export const ReplyId = positive;

export const Turn = Schema.Struct({
  text: Schema.NonEmptyString,
  revision: field,
});

export const Phase = Schema.Literals([
  "waiting",
  "greeting",
  "listening",
  "prepared",
  "speaking",
  "closed",
]);

export const Status = Schema.Struct({
  phase: Phase,
  replyId: Schema.Natural,
  verified: Schema.Boolean,
});

export const TurnMetrics = Schema.Struct({
  preemptive: Schema.Struct({ hits: Schema.Natural, cancels: Schema.Natural }),
  speculative_recall: Schema.Struct({
    hits: Schema.Natural,
    misses: Schema.Natural,
    savedMs: Schema.Natural,
  }),
  mouthToEar: Schema.Struct({
    captureMs: Schema.Natural,
    endOfTurnMs: Schema.Natural,
    firstPhraseMs: Schema.Natural,
    firstPcmMs: Schema.Natural,
    playoutMs: Schema.Natural,
    remoteAudibleMs: Schema.NullOr(Schema.Natural),
  }),
});
