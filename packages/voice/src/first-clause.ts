import { tokenize } from "@livekit/agents";

import {
  findFirstClauseCut,
  FirstClauseStream,
  hasSpokenWords,
  hasUnclosedBracket,
} from "./first-clause-stream.js";
import type { FirstClauseOptions } from "./first-clause-stream.js";

export type { FirstClauseOptions } from "./first-clause-stream.js";

export {
  findFirstClauseCut,
  hasSpokenWords,
  hasUnclosedBracket,
  spokenClauseText,
} from "./first-clause-stream.js";

const mergeFallbackTokens = (tokens: readonly string[]): string[] => {
  const merged: string[] = [];
  let carry = "";

  for (const token of tokens) {
    const combined = carry ? `${carry} ${token}` : token;

    if (hasUnclosedBracket(combined) || !hasSpokenWords(combined)) {
      carry = combined;
      continue;
    }

    carry = "";
    merged.push(combined);
  }

  if (carry) {
    merged.push(carry);
  }

  return merged;
};

class FirstClauseSentenceTokenizer extends tokenize.SentenceTokenizer {
  readonly #base = new tokenize.blingfire.SentenceTokenizer();
  readonly #options: FirstClauseOptions;

  constructor(options: FirstClauseOptions = {}) {
    super();
    this.#options = options;
  }

  override tokenize(text: string, language?: string): string[] {
    const cut = findFirstClauseCut(text, this.#options);

    if (cut === -1) {
      const trimmed = text.trim();

      return trimmed ? [trimmed] : [];
    }

    const first = text.slice(0, cut).trim();
    const rest = text.slice(cut);

    const tail = rest.trim()
      ? mergeFallbackTokens(this.#base.tokenize(rest, language))
      : [];

    return first ? [first, ...tail] : tail;
  }

  override stream(language?: string): tokenize.SentenceStream {
    return new FirstClauseStream(this.#base, language, this.#options);
  }
}

export const firstClauseTokenizer = (
  options: FirstClauseOptions = {}
): tokenize.SentenceTokenizer => new FirstClauseSentenceTokenizer(options);
