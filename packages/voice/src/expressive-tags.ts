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

export const tagRouter = (model: typeof TtsProfile.Type.model) => {
  let depth = 0;
  let pending = "";
  let gap = false;
  let word = false;
  let speechGap = false;

  const push = (chunk: string) => {
    let text = "";
    let speech = "";
    const expressions: Cue[] = [];

    for (const char of chunk) {
      if (char === "[") {
        depth += 1;
        pending = depth === 1 ? "[" : "";
        continue;
      }

      if (depth > 0) {
        if (char !== "]") {
          if (pending && pending.length < 12) {
            pending += char;
          }

          continue;
        }

        depth -= 1;

        if (depth > 0) {
          continue;
        }

        const candidate = `${pending}]`;
        const match = tags.find(([tag]) => tag === candidate);
        const routed = match ? direction(model, match[0], match[1]) : "";

        if (match) {
          expressions.push(match[1]);
        }

        speech += routed;
        gap = word;
        speechGap = word && !routed;
        pending = "";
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
    depth = 0;
    pending = "";
    gap = false;
    speechGap = false;
    word = false;

    return push("");
  };

  return { push, finish };
};
