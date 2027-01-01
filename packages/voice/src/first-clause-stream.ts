import { shortuuid, tokenize } from "@livekit/agents";

export interface FirstClauseOptions {
  readonly minClauseChars?: number;
  readonly minClauseWords?: number;
}

const defaultMinClauseChars = 20;

const defaultMinClauseWords = 3;

const sentenceMinLength = 20;

const sentenceContextLength = 10;

const maxBracketLength = 64;

const bracketTagPattern = /\[\p{L}[^\]]{0,62}\]/gu;

const spokenWordPattern = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

const letterPattern = /\p{L}/u;

const digitPattern = /\d/u;

const whitespacePattern = /\s/u;

const closingWrapperPattern = /["'”’)]/u;

const trailingWordPattern = /(?:^|[\s([{"'“‘])(?<word>[\p{L}.]+)$/u;

const spaceBeforePunctuationPattern = /\s+(?<punct>[,.;:!?—–])/gu;

const abbreviations = new Set([
  "dr",
  "e.g",
  "etc",
  "i.e",
  "jr",
  "mr",
  "mrs",
  "ms",
  "prof",
  "sr",
  "st",
  "u.k",
  "u.s",
  "vs",
]);

const bracketEndAt = (text: string, open: number): number => {
  const next = text[open + 1];

  if (next === undefined) {
    return -1;
  }

  if (!letterPattern.test(next)) {
    return -2;
  }

  const limit = Math.min(text.length, open + maxBracketLength);

  for (let index = open + 2; index < limit; index += 1) {
    if (text[index] === "]") {
      return index;
    }

    if (text[index] === "[") {
      return -2;
    }
  }

  return text.length - open <= maxBracketLength ? -1 : -2;
};

export const hasUnclosedBracket = (text: string): boolean => {
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "[") {
      continue;
    }

    const end = bracketEndAt(text, index);

    if (end === -1) {
      return true;
    }

    if (end > index) {
      index = end;
    }
  }

  return false;
};

export const spokenClauseText = (text: string): string =>
  text
    .replaceAll(bracketTagPattern, " ")
    .replaceAll(/\s+/gu, " ")
    .replaceAll(spaceBeforePunctuationPattern, "$<punct>")
    .trim();

export const hasSpokenWords = (text: string): boolean => {
  spokenWordPattern.lastIndex = 0;

  return spokenWordPattern.test(spokenClauseText(text));
};

const spokenWordCount = (spoken: string): number =>
  spoken.match(spokenWordPattern)?.length ?? 0;

const isAbbreviation = (text: string, dotIndex: number): boolean => {
  const match = trailingWordPattern.exec(text.slice(0, dotIndex));
  const word = match?.groups?.word?.toLowerCase();

  if (word === undefined || word.length === 0) {
    return false;
  }

  return word.length === 1 || abbreviations.has(word);
};

const consumeWrappers = (text: string, start: number): number => {
  let end = start;

  while (end < text.length && closingWrapperPattern.test(text[end] ?? "")) {
    end += 1;
  }

  return end;
};

const meetsClauseMinimum = (
  prefix: string,
  minClauseChars: number,
  minClauseWords: number
): boolean => {
  const spoken = spokenClauseText(prefix);

  return (
    spoken.length >= minClauseChars && spokenWordCount(spoken) >= minClauseWords
  );
};

const sentenceCutAt = (
  buffer: string,
  index: number,
  minClauseChars: number,
  minClauseWords: number
): number => {
  const char = buffer[index] ?? "";
  const nextRaw = buffer[index + 1];

  if (nextRaw === "." || nextRaw === "!" || nextRaw === "?") {
    return -1;
  }

  const end = consumeWrappers(buffer, index + 1);
  const next = buffer[end];

  if (next === undefined || !whitespacePattern.test(next)) {
    return -1;
  }

  const ellipsis = char === "." && buffer[index - 1] === ".";

  if (char === "." && !ellipsis && isAbbreviation(buffer, index)) {
    return -1;
  }

  const prefix = buffer.slice(0, end);

  if (ellipsis) {
    return meetsClauseMinimum(prefix, minClauseChars, minClauseWords)
      ? end
      : -1;
  }

  return hasSpokenWords(prefix) ? end : -1;
};

const clauseCutAt = (
  buffer: string,
  index: number,
  minClauseChars: number,
  minClauseWords: number
): number => {
  const char = buffer[index] ?? "";
  const end = consumeWrappers(buffer, index + 1);
  const next = buffer[end];
  const hasSpaceAfter = next !== undefined && whitespacePattern.test(next);
  const prev = buffer[index - 1] ?? "";

  const boundaryReady =
    char === ":"
      ? hasSpaceAfter
      : hasSpaceAfter ||
        (next === undefined && (char !== "," || !digitPattern.test(prev)));

  if (!boundaryReady) {
    return -1;
  }

  return meetsClauseMinimum(
    buffer.slice(0, end),
    minClauseChars,
    minClauseWords
  )
    ? end
    : -1;
};

const unicodeDashCutAt = (
  buffer: string,
  index: number,
  minClauseChars: number,
  minClauseWords: number
): number => {
  const char = buffer[index] ?? "";

  if (buffer[index + 1] === char) {
    return -1;
  }

  const end = consumeWrappers(buffer, index + 1);
  const next = buffer[end];

  const boundaryReady =
    next === undefined ||
    whitespacePattern.test(next) ||
    letterPattern.test(next);

  if (!boundaryReady) {
    return -1;
  }

  return meetsClauseMinimum(
    buffer.slice(0, end),
    minClauseChars,
    minClauseWords
  )
    ? end
    : -1;
};

const spacedDashAt = (
  buffer: string,
  index: number,
  minClauseChars: number,
  minClauseWords: number
): readonly [cut: number, nextIndex: number] => {
  const prev = buffer[index - 1];

  if (prev === undefined || !whitespacePattern.test(prev)) {
    return [-1, index];
  }

  let dashEnd = index + 1;

  while (dashEnd < buffer.length && buffer[dashEnd] === "-") {
    dashEnd += 1;
  }

  const next = buffer[dashEnd];

  if (
    next !== undefined &&
    whitespacePattern.test(next) &&
    meetsClauseMinimum(buffer.slice(0, dashEnd), minClauseChars, minClauseWords)
  ) {
    return [dashEnd, dashEnd - 1];
  }

  return [-1, dashEnd - 1];
};

const boundaryCutAt = (
  buffer: string,
  index: number,
  minClauseChars: number,
  minClauseWords: number
): readonly [cut: number, nextIndex: number] => {
  const char = buffer[index] ?? "";

  if (char === "\n") {
    const end = index + 1;

    return [hasSpokenWords(buffer.slice(0, end)) ? end : -1, index];
  }

  if (char === "." || char === "!" || char === "?") {
    return [
      sentenceCutAt(buffer, index, minClauseChars, minClauseWords),
      index,
    ];
  }

  if (char === "," || char === ";" || char === ":" || char === "…") {
    return [clauseCutAt(buffer, index, minClauseChars, minClauseWords), index];
  }

  if (char === "—" || char === "–") {
    return [
      unicodeDashCutAt(buffer, index, minClauseChars, minClauseWords),
      index,
    ];
  }

  if (char === "-") {
    return spacedDashAt(buffer, index, minClauseChars, minClauseWords);
  }

  return [-1, index];
};

export const findFirstClauseCut = (
  buffer: string,
  options: FirstClauseOptions = {}
): number => {
  const minClauseChars = options.minClauseChars ?? defaultMinClauseChars;
  const minClauseWords = options.minClauseWords ?? defaultMinClauseWords;

  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] === "[") {
      const end = bracketEndAt(buffer, index);

      if (end === -1) {
        return -1;
      }

      if (end > index) {
        index = end;
      }

      continue;
    }

    const [cut, nextIndex] = boundaryCutAt(
      buffer,
      index,
      minClauseChars,
      minClauseWords
    );

    if (cut !== -1) {
      return cut;
    }

    index = nextIndex;
  }

  return -1;
};

const consumeToken = (
  pending: string,
  token: string,
  rest: readonly string[]
) => {
  const index = pending.indexOf(token);

  if (index !== -1) {
    return pending.slice(index + token.length).trimStart();
  }

  return rest.join(" ");
};

export class FirstClauseStream extends tokenize.SentenceStream {
  readonly #sentences: tokenize.SentenceTokenizer;
  readonly #language: string | undefined;
  readonly #options: FirstClauseOptions;
  #segmentId = shortuuid();
  #pending = "";
  #carry = "";
  #firstEmitted = false;
  #inputClosed = false;

  constructor(
    sentences: tokenize.SentenceTokenizer,
    language?: string,
    options: FirstClauseOptions = {}
  ) {
    super();
    this.#sentences = sentences;
    this.#language = language;
    this.#options = options;
  }

  #emit(token: string) {
    const trimmed = token.trim();

    if (!trimmed || this.closed) {
      return;
    }

    this.queue.put({ token: trimmed, segmentId: this.#segmentId });
  }

  #drainSentences() {
    if (this.#pending.length < sentenceContextLength) {
      return;
    }

    while (true) {
      const tokens = this.#sentences.tokenize(this.#pending, this.#language);

      if (tokens.length <= 1) {
        break;
      }

      const [first, ...rest] = tokens;

      if (
        first === undefined ||
        first.length === 0 ||
        hasUnclosedBracket(first)
      ) {
        break;
      }

      this.#pending = consumeToken(this.#pending, first, rest);
      this.#carry = this.#carry ? `${this.#carry} ${first}` : first;

      if (
        !hasUnclosedBracket(this.#carry) &&
        hasSpokenWords(this.#carry) &&
        this.#carry.length >= sentenceMinLength
      ) {
        const ready = this.#carry;
        this.#carry = "";
        this.#emit(ready);
      }
    }
  }

  override pushText(text: string): void {
    if (this.#inputClosed) {
      throw new Error("Input is closed");
    }

    if (this.closed) {
      throw new Error("Stream is closed");
    }

    if (!text) {
      return;
    }

    this.#pending += text;

    if (!this.#firstEmitted) {
      const cut = findFirstClauseCut(this.#pending, this.#options);

      if (cut === -1) {
        return;
      }

      const first = this.#pending.slice(0, cut);
      this.#pending = this.#pending.slice(cut).trimStart();
      this.#firstEmitted = true;
      this.#emit(first);
    }

    this.#drainSentences();
  }

  override flush(): void {
    if (this.#inputClosed) {
      throw new Error("Input is closed");
    }

    if (this.closed) {
      throw new Error("Stream is closed");
    }

    if (!this.#firstEmitted) {
      const pending = this.#pending.trim();
      this.#pending = "";

      if (pending) {
        this.#firstEmitted = true;
        this.#emit(pending);
      }

      this.#segmentId = shortuuid();

      return;
    }

    if (this.#pending) {
      for (const token of this.#sentences.tokenize(
        this.#pending,
        this.#language
      )) {
        this.#carry = this.#carry ? `${this.#carry} ${token}` : token;
      }

      this.#pending = "";
    }

    if (this.#carry) {
      const trailing = this.#carry;
      this.#carry = "";
      this.#emit(trailing);
    }

    this.#segmentId = shortuuid();
  }

  override endInput(): void {
    if (this.#inputClosed) {
      throw new Error("Input is closed");
    }

    if (this.closed) {
      throw new Error("Stream is closed");
    }

    this.flush();
    this.#inputClosed = true;
    this.queue.close();
  }
}
