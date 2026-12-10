import { implement } from "@rat-stack/capability/implement";
import { Context, Effect, Layer } from "effect";

import {
  UnknownPrompt,
  getPromptContract,
  listPromptsContract,
} from "./contracts.js";
import type { AssetReadError, Prompt, PromptSummary } from "./contracts.js";

export class PromptLibrary extends Context.Service<
  PromptLibrary,
  {
    readonly list: Effect.Effect<
      readonly (typeof PromptSummary.Type)[],
      AssetReadError
    >;
    readonly get: (
      slug: string
    ) => Effect.Effect<typeof Prompt.Type, AssetReadError | UnknownPrompt>;
  }
>()("@rat-stack/core/prompts/PromptLibrary") {
  static readonly layer = (prompts: readonly (typeof Prompt.Type)[]) =>
    Layer.succeed(PromptLibrary, {
      get: Effect.fn("PromptLibrary.get")(function* get(slug: string) {
        const prompt = prompts.find((candidate) => candidate.slug === slug);

        if (prompt === undefined) {
          return yield* new UnknownPrompt({
            message: "Choose a slug returned by listPrompts.",
            slug,
          });
        }

        return prompt;
      }),
      list: Effect.succeed(
        prompts.map(({ body: _body, ...summary }) => summary)
      ),
    });
}

export const listPrompts = implement(listPromptsContract, () =>
  PromptLibrary.use((library) =>
    library.list.pipe(Effect.map((prompts) => ({ prompts })))
  )
);

export const getPrompt = implement(getPromptContract, ({ slug }) =>
  PromptLibrary.use((library) => library.get(slug))
);
