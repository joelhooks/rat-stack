import { defineContract } from "@rat-stack/capability/contract";
import { implement } from "@rat-stack/capability/implement";
import { Effect, Option, Schema } from "effect";

import {
  decodeAffect,
  Status,
  SttProfile,
  TtsProfile,
  Turn,
} from "./contracts.js";
import type { VoiceSession } from "./session.js";
import { sameTurn } from "./speculative-recall.js";

const read = {
  authorization: {
    action: "voice.inspect",
    policyClass: "invoke",
    surfaces: ["session"],
  },
  input: Schema.Struct({}),
  failure: Schema.Never,
  annotations: { readOnly: true },
} as const;

const voiceInspectContract = defineContract("voice_inspect", {
  ...read,
  description: "Check which private services the current call can use.",
  output: Schema.Struct({ recall: Schema.Boolean, avatar: Schema.Boolean }),
});

const voiceStatusContract = defineContract("voice_status", {
  ...read,
  description: "Read the call phase and reply number.",
  output: Status,
});

const voiceConfigContract = defineContract("voice_config", {
  ...read,
  description: "Read the selected speech profiles without caller details.",
  output: Schema.Struct({ stt: SttProfile, tts: TtsProfile }),
});

const voiceDryRunContract = defineContract("voice_dry_run", {
  ...read,
  description:
    "Compare two turn revisions without starting generation or playout.",
  input: Schema.Struct({ prepared: Turn, confirmed: Turn }),
  output: Schema.Struct({ equivalent: Schema.Boolean }),
});

const voiceWireCheckContract = defineContract("voice_wire_check", {
  ...read,
  description: "Validate an affect packet without forwarding it.",
  input: Schema.Struct({ packet: Schema.String }),
  output: Schema.Struct({ valid: Schema.Boolean }),
});

export const voiceCapabilities = (session: VoiceSession) =>
  [
    implement(voiceInspectContract, () =>
      Effect.sync(() => {
        const { phase, verified } = session.status();

        return {
          recall: verified && (phase === "prepared" || phase === "listening"),
          avatar: verified,
        };
      })
    ),
    implement(voiceStatusContract, () => Effect.sync(session.status)),
    implement(voiceConfigContract, () => Effect.succeed(session.profiles)),
    implement(voiceDryRunContract, ({ prepared, confirmed }) =>
      Effect.succeed({ equivalent: sameTurn(prepared, confirmed) })
    ),
    implement(voiceWireCheckContract, ({ packet }) =>
      Effect.succeed({ valid: Option.isSome(decodeAffect(packet)) })
    ),
  ] as const;
