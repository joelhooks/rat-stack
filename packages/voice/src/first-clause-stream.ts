import { shortuuid, tokenize } from "@livekit/agents";
import { Effect } from "effect";

export interface FirstClauseOptions {
  readonly minClauseChars?: number;
  readonly minClauseWords?: number;
}

const rules = {
  minChars: 20,
  minWords: 3,
  closedTag: /\[\p{L}[^[\]]{0,62}\]/gu,
  unclosedTag: /\[(?:\p{L}[^[\]]{0,62})?$/u,
  spokenWord: /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu,
  digit: /\d/u,
  trailingWord: /(?:^|[\s([{"'“‘])(?<word>[\p{L}.]+)$/u,
  spaceBeforePunct: /\s+(?<punct>[,.;:!?—–])/gu,
  abbrev: /^(?:dr|e\.g|etc|i\.e|jr|mr|mrs|ms|prof|sr|st|u\.k|u\.s|vs)$/u,
  boundary:
    /\[\p{L}[^[\]]{0,62}\]|\[(?:\p{L}[^[\]]{0,62})?$|\n|(?:\.{2,}|[.!?])["'”’)]*(?=\s)|:["'”’)]*(?=\s)|[,;…]["'”’)]*(?=\s|$)|(?<![—–])[—–](?![—–])["'”’)]*(?=\s|\p{L}|$)|(?<=\s)-+(?=\s)/gu,
} as const;

export const hasUnclosedBracket = (text: string): boolean =>
  rules.unclosedTag.test(text.replaceAll(rules.closedTag, ""));

export const spokenClauseText = (text: string): string =>
  text
    .replaceAll(rules.closedTag, " ")
    .replaceAll(/\s+/gu, " ")
    .replaceAll(rules.spaceBeforePunct, "$<punct>")
    .trim();

export const hasSpokenWords = (text: string): boolean => {
  rules.spokenWord.lastIndex = 0;

  return rules.spokenWord.test(spokenClauseText(text));
};

const isAbbreviation = (text: string, dotIndex: number) => {
  const word = rules.trailingWord
    .exec(text.slice(0, dotIndex))
    ?.groups?.word?.toLowerCase();

  return (
    word !== undefined &&
    word.length > 0 &&
    (word.length === 1 || rules.abbrev.test(word))
  );
};

export const findFirstClauseCut = (
  buffer: string,
  options: FirstClauseOptions = {}
): number => {
  const minChars = options.minClauseChars ?? rules.minChars;
  const minWords = options.minClauseWords ?? rules.minWords;

  for (const match of buffer.matchAll(rules.boundary)) {
    const [token] = match;
    const start = match.index;
    const end = start + token.length;

    if (token.startsWith("[")) {
      if (!token.endsWith("]")) {
        return -1;
      }

      continue;
    }

    const skip =
      (token.startsWith(".") &&
        !token.startsWith("..") &&
        isAbbreviation(buffer, start)) ||
      (token.startsWith(",") &&
        end === buffer.length &&
        rules.digit.test(buffer[start - 1] ?? ""));

    if (skip) {
      continue;
    }

    const spoken = spokenClauseText(buffer.slice(0, end));

    if (
      spoken.length >= minChars &&
      (spoken.match(rules.spokenWord)?.length ?? 0) >= minWords
    ) {
      return end;
    }
  }

  return -1;
};

interface TailCarry {
  token: string;
  segmentId: string;
}

const nextTailToken = (
  tail: tokenize.SentenceStream,
  carry: TailCarry
): Promise<IteratorResult<tokenize.TokenData>> =>
  Effect.runPromise(
    Effect.gen(function* nextTail() {
      while (true) {
        const step = yield* Effect.promise(() => tail.next());

        if (step.done === true) {
          if (!carry.token) {
            return step;
          }

          const { token, segmentId } = carry;
          carry.token = "";

          return { done: false as const, value: { token, segmentId } };
        }

        const { token, segmentId } = step.value;
        const combined = carry.token ? `${carry.token} ${token}` : token;

        if (hasUnclosedBracket(combined) || !hasSpokenWords(combined)) {
          carry.token = combined;
          carry.segmentId = segmentId;
          continue;
        }

        carry.token = "";

        return { done: false as const, value: { token: combined, segmentId } };
      }
    })
  );

export class FirstClauseStream extends tokenize.SentenceStream {
  readonly #sentences: tokenize.SentenceTokenizer;
  readonly #options: FirstClauseOptions;
  readonly #carry: TailCarry = { token: "", segmentId: "" };
  #segmentId = shortuuid();
  #pending = "";
  #headQueued = 0;
  #headTaken = 0;
  #tail: tokenize.SentenceStream | undefined;
  #inputClosed = false;

  constructor(
    sentences: tokenize.SentenceTokenizer,
    options: FirstClauseOptions = {}
  ) {
    super();
    this.#sentences = sentences;
    this.#options = options;
  }

  #assertOpen() {
    if (this.#inputClosed || this.closed) {
      throw new Error(
        this.#inputClosed ? "Input is closed" : "Stream is closed"
      );
    }
  }

  #emitHead(token: string) {
    const trimmed = token.trim();

    if (!trimmed || this.closed) {
      return false;
    }

    this.#headQueued += 1;
    this.queue.put({ token: trimmed, segmentId: this.#segmentId });

    return true;
  }

  #openTail(rest: string) {
    this.#tail = this.#sentences.stream();

    if (rest) {
      this.#tail.pushText(rest);
    }
  }

  override pushText(text: string): void {
    this.#assertOpen();

    if (!text) {
      return;
    }

    if (this.#tail) {
      this.#tail.pushText(text);

      return;
    }

    this.#pending += text;
    const cut = findFirstClauseCut(this.#pending, this.#options);

    if (cut !== -1) {
      const first = this.#pending.slice(0, cut);
      const rest = this.#pending.slice(cut).trimStart();
      this.#pending = "";
      this.#emitHead(first);
      this.#openTail(rest);
    }
  }

  override flush(): void {
    this.#assertOpen();

    if (this.#tail) {
      this.#tail.flush();

      return;
    }

    const pending = this.#pending;
    this.#pending = "";

    if (this.#emitHead(pending)) {
      this.#openTail("");
    }

    this.#segmentId = shortuuid();
  }

  override endInput(): void {
    this.#assertOpen();
    this.#inputClosed = true;

    if (this.#tail) {
      this.#tail.endInput();

      return;
    }

    const pending = this.#pending;
    this.#pending = "";
    this.#emitHead(pending);
    this.queue.close();
  }

  override next(): Promise<IteratorResult<tokenize.TokenData>> {
    if (!this.#tail || this.#headTaken < this.#headQueued) {
      this.#headTaken += 1;

      return this.queue.next();
    }

    return nextTailToken(this.#tail, this.#carry);
  }

  override close(): void {
    this.#tail?.close();
    super.close();
  }
}
