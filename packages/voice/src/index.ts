export {
  Call,
  Caller,
  FaceTimeClaim,
  TtsProfile,
  SttProfile,
  VoiceConfig,
  Expression,
  AffectKind,
  RatAffectPacket,
  TimedWord,
  Transcript,
  AudioFrame,
  MediaBatch,
  ReplyId,
  ReplyOutcome,
  ReplyErrorType,
  Turn,
  Phase,
  Status,
  decodeAffect,
} from "./contracts.js";

export { CallRefused, ReplyRefused, MemoryUnavailable } from "./errors.js";

export {
  AvatarSink,
  VoiceTransport,
  RecallProvider,
  SttProvider,
  LlmProvider,
  TtsProvider,
} from "./ports.js";

export type { Batch } from "./ports.js";

export { claimBody } from "./admission.js";

export type { History, HistoryEntry, Prompt } from "./prompt.js";

export { promptBuilder as makePrompt } from "./prompt.js";

export { tagRouter as makeTagRouter } from "./expressive-tags.js";

export {
  normalizeUtteranceForPrewarm,
  sameTurn,
} from "./speculative-recall.js";

export { openCall } from "./session.js";

export { voiceCapabilities } from "./capabilities.js";

export type { VoiceSession } from "./session.js";
