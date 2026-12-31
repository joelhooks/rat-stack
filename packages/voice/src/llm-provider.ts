import { Context } from "effect";
import type { Stream } from "effect";

import type { CallRefused } from "./errors.js";
import type { Prompt } from "./prompt.js";

export class LlmProvider extends Context.Service<
  LlmProvider,
  {
    readonly generate: (prompt: Prompt) => Stream.Stream<string, CallRefused>;
  }
>()("@rat-stack/voice/llm-provider/LlmProvider") {}
