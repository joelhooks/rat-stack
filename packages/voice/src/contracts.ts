import { Schema } from "effect";

const positive = Schema.Int.check(Schema.isGreaterThan(0));

export const validTimeoutMs = Schema.is(positive);

const fraction = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: 1 })
);

const field = Schema.NonEmptyString.check(Schema.isPattern(/^[!-~]+$/u));

export const FaceTimeClaim = Schema.Struct({
  room: field,
  identity: field,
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
    cloneStrength: Schema.optionalKey(fraction),
    gainDb: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    model: Schema.Literal("eleven_flash_v2_5"),
    gainDb: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    model: Schema.Literal("inworld_tts2_flash"),
    gainDb: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    model: Schema.Literal("fish_drama3_int4"),
    gainDb: Schema.optionalKey(Schema.Finite),
  }),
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
  bridge: Schema.optionalKey(
    Schema.Struct({ roomPrefix: field, identityPrefix: field })
  ),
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
});

const alignment = Schema.Array(
  Schema.Union([
    TimedWord,
    Schema.Struct({
      text: Schema.String,
      startTime: Schema.optionalKey(Schema.Never),
      endTime: Schema.optionalKey(Schema.Never),
    }),
  ])
);

export const Transcript = Schema.Struct({
  event: Schema.Literals(["interim", "eager", "resumed", "final"]),
  text: Schema.String,
});

const pcm = {
  audio: Schema.Uint8Array,
  sampleRate: positive,
  channels: positive,
};

const completeSamples = Schema.makeFilter(
  ({ audio, channels }: { audio: Uint8Array; channels: number }) =>
    audio.length > 0 && audio.length % (2 * channels) === 0
);

export const AudioFrame = Schema.Struct({
  ...pcm,
  words: alignment,
}).check(completeSamples);

const playout = {
  ...pcm,
  expressions: Schema.Array(Expression),
};

export const validPlayout = Schema.is(
  Schema.Struct(playout).check(completeSamples)
);

export const MediaBatch = Schema.Struct({
  ...playout,
  words: Schema.optionalKey(alignment),
}).check(completeSamples);

export const ReplyErrorType = Schema.Literals([
  "CallRefused",
  "ReplyRefused",
  "TimeoutException",
  "Interrupt",
  "HttpError",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "Error",
  "Unknown",
]);

export const ReplyOutcome = Schema.Struct({
  replyId: positive,
  outcome: Schema.Literals(["finished", "cut", "failed"]),
  errorType: Schema.optionalKey(ReplyErrorType),
  reason: Schema.optionalKey(
    Schema.Literals(["model", "synthesis", "subscription-timeout"])
  ),
  playedMs: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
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

const timingMs = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 })
);

const peakLevel = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 32_767 })
);

export const RecognitionTiming = Schema.Struct({
  kind: Schema.Literal("recognition"),
  speechStartMs: timingMs,
  firstTextMs: Schema.optionalKey(timingMs),
  eagerMs: Schema.optionalKey(timingMs),
  lastLoudFrameMs: Schema.optionalKey(timingMs),
  finalMs: timingMs,
  eager: Schema.Boolean,
});

export const ModelTiming = Schema.Struct({
  kind: Schema.Literal("model"),
  replyId: positive,
  eager: Schema.Boolean,
  modelRequestMs: timingMs,
  modelFirstWordMs: Schema.optionalKey(timingMs),
});

export const TtsTiming = Schema.Struct({
  kind: Schema.Literal("voice"),
  replyId: positive,
  eager: Schema.Boolean,
  ttsFirstTextMs: Schema.optionalKey(timingMs),
  ttsConnectedMs: Schema.optionalKey(timingMs),
  ttsFirstAudioMs: Schema.optionalKey(timingMs),
  ttsFirstFrameMs: Schema.optionalKey(timingMs),
});

export const LoudnessTiming = Schema.Struct({
  kind: Schema.Literal("loudness"),
  atMs: timingMs,
  peak: peakLevel,
  lastLoudFrameMs: Schema.optionalKey(timingMs),
});

export const GreetingTiming = Schema.Struct({
  kind: Schema.Literal("greeting"),
  greetingStartMs: timingMs,
  greetingEndMs: timingMs,
});

export const TimingEvent = Schema.Union([
  RecognitionTiming,
  ModelTiming,
  TtsTiming,
  LoudnessTiming,
  GreetingTiming,
]);
