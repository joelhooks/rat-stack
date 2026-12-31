import type { Expression, TtsProfile } from "./contracts.js";

type Cue = typeof Expression.Type;

const tags = [
  ["[laughs]", "laugh"],
  ["[sighs]", "sigh"],
  ["[whispers]", "whisper"],
] as const;

const direction = (
  model: typeof TtsProfile.Type.model,
  tag: string,
  kind: Cue
) => {
  switch (model) {
    case "eleven_v4_turbo": {
      return ` ${tag} `;
    }

    case "eleven_flash_v2_5": {
      return "";
    }

    case "inworld_tts2_flash": {
      return kind === "whisper" ? "" : ` [${kind}] `;
    }

    case "fish_drama3_int4": {
      return ` ${tag} `;
    }

    default: {
      return model satisfies never;
    }
  }
};

export const makeTagRouter = (model: typeof TtsProfile.Type.model) => {
  let pending = "";

  const push = (chunk: string) => {
    let text = "";
    let speech = "";
    const expressions: Cue[] = [];

    for (const char of chunk) {
      pending += char;

      while (pending.length > 0) {
        const prefix = pending;
        const candidate = tags.find(([tag]) => tag.startsWith(prefix));

        if (candidate) {
          const [tag, kind] = candidate;

          if (tag === pending) {
            speech += direction(model, tag, kind);
            expressions.push(kind);
            pending = "";
          }

          break;
        }

        text += pending.charAt(0);
        speech += pending.charAt(0);
        pending = pending.slice(1);
      }
    }

    return { captions: text, visemes: text, speech, expressions };
  };

  const finish = () => {
    const text = pending;
    pending = "";

    return { captions: text, visemes: text, speech: text, expressions: [] };
  };

  return { push, finish };
};
