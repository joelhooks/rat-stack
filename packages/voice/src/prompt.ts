import { Redacted } from "effect";
import type { Effect } from "effect";

import type { Turn } from "./contracts.js";
import type { VoiceSession } from "./session.js";

export interface HistoryEntry {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export type History = Redacted.Redacted<readonly HistoryEntry[]>;

export type RecallReason = Effect.Success<
  ReturnType<VoiceSession["recallResult"]>
>["reason"];

export const promptBuilder = (persona: string, rules: readonly string[]) => {
  const prefix = Object.freeze({
    text: [persona, ...rules].join("\n"),
    cache_control: Object.freeze({ type: "ephemeral" as const }),
  });

  return (
    turn: typeof Turn.Type,
    clock: string,
    recall: readonly string[],
    _reason?: RecallReason,
    history?: History
  ) => {
    const prior = history ? Redacted.value(history) : [];

    return {
      prefix,
      tail: { clock, recall: [...recall], turn: turn.text },
      historyLength: prior.length,
      messages: Redacted.make(
        Object.freeze([
          Object.freeze({ role: "system" as const, content: prefix.text }),
          ...prior,
          Object.freeze({ role: "user" as const, content: turn.text }),
        ])
      ),
    };
  };
};

export type Prompt = ReturnType<ReturnType<typeof promptBuilder>>;
