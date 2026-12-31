import type { Expression, TtsProfile } from "./contracts.js";

type Cue = typeof Expression.Type;

const tags = [
  ["[laughs]", "laugh"],
  ["[sighs]", "sigh"],
  ["[whispers]", "whisper"],
] as const;

const maxDirectionLength = 64;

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

export const tagRouter = (model: typeof TtsProfile.Type.model) => {
  let pending = "";
  let gap = false;
  let word = false;
  let speechGap = false;

  const push = (chunk: string) => {
    let text = "";
    let speech = "";
    const expressions: Cue[] = [];

    const plain = (literal: string) => {
      text += literal;
      speech += literal;
      gap = false;
      speechGap = false;
      word = /[\p{L}\p{N}]$/u.test(literal);
    };

    for (const char of chunk) {
      if (char === "[") {
        if (pending) {
          plain(pending);
        }

        pending = char;
        continue;
      }

      if (pending) {
        pending += char;

        if (char !== "]" && pending.length <= maxDirectionLength) {
          continue;
        }

        const literal = pending;
        pending = "";

        if (literal.length > maxDirectionLength || !/^\[\p{L}/u.test(literal)) {
          plain(literal);
          continue;
        }

        const candidate = literal.toLowerCase();
        const match = tags.find(([tag]) => tag === candidate);
        const routed = match ? direction(model, match[0], match[1]) : "";

        if (match) {
          expressions.push(match[1]);
        }

        speech += routed;
        gap = word;
        speechGap = word && !routed;
        continue;
      }

      word = /[\p{L}\p{N}]/u.test(char);
      text += gap && word ? ` ${char}` : char;
      speech += speechGap && word ? ` ${char}` : char;
      gap = false;
      speechGap = false;
    }

    return { captions: text, visemes: text, speech, expressions };
  };

  const finish = () => {
    const literal = pending;
    pending = "";
    gap = false;
    speechGap = false;
    word = false;

    return {
      speech: literal,
      captions: literal,
      visemes: literal,
      expressions: [],
    };
  };

  return { push, finish };
};
