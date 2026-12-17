import { Effect } from "effect";

export const CrashTail = Effect.void;

export const crashTailConsumers = Effect.succeed<never[]>([]);
