import type { Turn } from "./contracts.js";

export const promptBuilder = (persona: string, rules: readonly string[]) => {
  const prefix = Object.freeze({
    text: [persona, ...rules].join("\n"),
    cache_control: Object.freeze({ type: "ephemeral" as const }),
  });

  return (
    turn: typeof Turn.Type,
    clock: string,
    recall: readonly string[]
  ) => ({
    prefix,
    tail: { clock, recall: [...recall], turn: turn.text },
  });
};

export type Prompt = ReturnType<ReturnType<typeof promptBuilder>>;
