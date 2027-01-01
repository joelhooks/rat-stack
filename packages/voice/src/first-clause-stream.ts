import { shortuuid, tokenize } from "@livekit/agents";
import { Effect } from "effect";

export interface FirstClauseOptions {
  readonly minClauseChars?: number;
  readonly minClauseWords?: number;
}

const rules = {
  minChars: 20,
  minWords: 3,
  minClauseFollowWords: 3,
  maxPendingChars: 300,
  closedTag: /\[\p{L}[^[\]]{0,62}\]/gu,
  unclosedTag: /\[(?:\p{L}[^[\]]{0,62})?$/u,
  noSpokenFollows:
    /^(?:[^\p{L}\p{N}[\]]|\[\p{L}[^[\]]{0,62}\])*(?:\[(?:\p{L}[^[\]]{0,62})?)?$/u,
  spokenWord: /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu,
  trailingWord: /(?:^|[\s([{"'“‘])(?<word>[\p{L}.]+)$/u,
  spaceBeforePunct: /\s+(?<punct>[,.;:!?—–])/gu,
  abbrev: /^(?:dr|e\.g|etc|i\.e|jr|mr|mrs|ms|prof|sr|st|u\.k|u\.s|vs)$/u,
  sentenceStop: /\n|[.!?](?![.!?])["'”’)]*(?=\s|$)/gu,
  boundary:
    /\[\p{L}[^[\]]{0,62}\]|\[(?:\p{L}[^[\]]{0,62})?$|\n|[.!?](?![.!?])["'”’)]*(?=\s)|[,;:…]["'”’)]*(?=\s)|(?<![—–])[—–](?![—–])["'”’)]*(?=\s|\p{L})|(?<=\s)-+(?=\s)/gu,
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
  const sliceStart = Math.max(0, dotIndex - 16);

  const word = rules.trailingWord
    .exec(text.slice(sliceStart, dotIndex))
    ?.groups?.word?.toLowerCase();

  return (
    word !== undefined &&
    word.length > 0 &&
    (word.length === 1 || rules.abbrev.test(word))
  );
};

const sameSentenceWordCount = (after: string): number => {
  const cleaned = after
    .replaceAll(rules.closedTag, " ")
    .replace(rules.unclosedTag, "");

  for (const match of cleaned.matchAll(rules.sentenceStop)) {
    const [token] = match;
    const start = match.index;

    if (
      token.startsWith(".") &&
      (cleaned[start - 1] === "." || isAbbreviation(cleaned, start))
    ) {
      continue;
    }

    return cleaned.slice(0, start).match(rules.spokenWord)?.length ?? 0;
  }

  return cleaned.match(rules.spokenWord)?.length ?? 0;
};

const isSentenceBoundary = (buffer: string, start: number, token: string) =>
  token === "\n" ||
  token.startsWith("!") ||
  token.startsWith("?") ||
  (token.startsWith(".") && buffer[start - 1] !== ".");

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
      continue;
    }

    if (
      token.startsWith(".") &&
      buffer[start - 1] !== "." &&
      isAbbreviation(buffer, start)
    ) {
      continue;
    }

    const spoken = spokenClauseText(buffer.slice(0, end));

    if (
      spoken.length < minChars ||
      (spoken.match(rules.spokenWord)?.length ?? 0) < minWords
    ) {
      continue;
    }

    const after = buffer.slice(end);

    if (isSentenceBoundary(buffer, start, token)) {
      if (rules.noSpokenFollows.test(after.trimStart())) {
        return -1;
      }

      return end;
    }

    if (sameSentenceWordCount(after) >= rules.minClauseFollowWords) {
      return end;
    }
  }

  return -1;
};

interface StreamState {
  readonly head: tokenize.TokenData[];
  readonly carry: { token: string; segmentId: string };
  tail: tokenize.SentenceStream | undefined;
  waiter: (() => void) | undefined;
  closed: boolean;
  inputClosed: boolean;
}

const notify = (state: StreamState) => {
  const wake = state.waiter;
  state.waiter = undefined;
  wake?.();
};

const waitForUpdate = (state: StreamState) =>
  Effect.callback<undefined>((resume) => {
    state.waiter = () => {
      resume(Effect.undefined);
    };
  });

const nextTailStep = (
  tail: tokenize.SentenceStream,
  state: StreamState
): Effect.Effect<IteratorResult<tokenize.TokenData>> =>
  Effect.gen(function* readTail() {
    while (true) {
      const step = yield* Effect.promise(() => tail.next());

      if (step.done === true) {
        if (state.closed || !state.carry.token) {
          return step;
        }

        const { token, segmentId } = state.carry;
        state.carry.token = "";

        return { done: false as const, value: { token, segmentId } };
      }

      const { token, segmentId } = step.value;

      const combined = state.carry.token
        ? `${state.carry.token} ${token}`
        : token;

      if (hasUnclosedBracket(combined) || !hasSpokenWords(combined)) {
        state.carry.token = combined;
        state.carry.segmentId = segmentId;
        continue;
      }

      state.carry.token = "";

      return { done: false as const, value: { token: combined, segmentId } };
    }
  });

const nextToken = (
  state: StreamState
): Promise<IteratorResult<tokenize.TokenData>> =>
  Effect.runPromise(
    Effect.gen(function* readNext() {
      while (true) {
        const head = state.head.shift();

        if (head !== undefined) {
          return { done: false as const, value: head };
        }

        if (state.tail) {
          return yield* nextTailStep(state.tail, state);
        }

        if (state.closed || state.inputClosed) {
          return { done: true as const, value: undefined };
        }

        yield* waitForUpdate(state);
      }
    })
  );

export class FirstClauseStream extends tokenize.SentenceStream {
  readonly #sentences: tokenize.SentenceTokenizer;
  readonly #options: FirstClauseOptions;
  readonly #state: StreamState = {
    head: [],
    carry: { token: "", segmentId: "" },
    tail: undefined,
    waiter: undefined,
    closed: false,
    inputClosed: false,
  };

  #segmentId = shortuuid();
  #pending = "";

  constructor(
    sentences: tokenize.SentenceTokenizer,
    options: FirstClauseOptions = {}
  ) {
    super();
    this.#sentences = sentences;
    this.#options = options;
  }

  #assertOpen() {
    if (this.#state.inputClosed || this.closed) {
      throw new Error(
        this.#state.inputClosed ? "Input is closed" : "Stream is closed"
      );
    }
  }

  #emitHead(token: string) {
    const trimmed = token.trim();

    if (!trimmed || this.closed) {
      return false;
    }

    this.#state.head.push({ token: trimmed, segmentId: this.#segmentId });
    notify(this.#state);

    return true;
  }

  #openTail(rest: string) {
    this.#state.tail = this.#sentences.stream();

    if (rest) {
      this.#state.tail.pushText(rest);
    }

    notify(this.#state);
  }

  override pushText(text: string): void {
    this.#assertOpen();

    if (!text) {
      return;
    }

    if (this.#state.tail) {
      this.#state.tail.pushText(text);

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

      return;
    }

    if (this.#pending.length >= rules.maxPendingChars) {
      const pending = this.#pending;
      this.#pending = "";
      this.#openTail(pending);
    }
  }

  override flush(): void {
    this.#assertOpen();

    if (this.#state.tail) {
      this.#state.tail.flush();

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
    this.#state.inputClosed = true;

    if (this.#state.tail) {
      this.#state.tail.endInput();

      return;
    }

    const pending = this.#pending;
    this.#pending = "";
    this.#emitHead(pending);
    notify(this.#state);
    this.queue.close();
  }

  override next(): Promise<IteratorResult<tokenize.TokenData>> {
    return nextToken(this.#state);
  }

  override close(): void {
    this.#state.closed = true;
    this.#state.tail?.close();
    notify(this.#state);
    super.close();
  }
}
