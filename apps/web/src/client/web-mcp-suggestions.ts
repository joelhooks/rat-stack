import { toWebMcp } from "@rat-stack/capability/web-mcp";
import type { WebMcpContext } from "@rat-stack/capability/web-mcp";
import type { suggestLoreContract } from "@rat-stack/core/contracts";
import { suggestionContracts } from "@rat-stack/core/contracts";
import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpBody, HttpClient } from "effect/http";

export const suggestionWebMcp = toWebMcp(suggestionContracts);

const [{ output, failure }] = suggestionContracts;

const decodeReceipt = Schema.decodeUnknownEffect(Schema.toCodecJson(output));

const decodeFailure = Schema.decodeUnknownEffect(Schema.toCodecJson(failure));

const postSuggestion =
  (name: (typeof suggestionContracts)[number]["name"], origin: string) =>
  (input: typeof suggestLoreContract.input.Type) =>
    Effect.gen(function* postSuggestionOverHttp() {
      const client = yield* HttpClient.HttpClient;

      const response = yield* client.post(new URL(`/api/${name}`, origin), {
        body: HttpBody.text(JSON.stringify(input), "application/json"),
      });

      const body = yield* response.json;

      if (response.status >= 200 && response.status < 300) {
        return yield* decodeReceipt(body);
      }

      return yield* decodeFailure(body).pipe(Effect.flatMap(Effect.fail));
    }).pipe(Effect.provide(FetchHttpClient.layer));

export const suggestionInvokers = (origin: string) => ({
  suggestLore: postSuggestion("suggestLore", origin),
  suggestNews: postSuggestion("suggestNews", origin),
  suggestPerson: postSuggestion("suggestPerson", origin),
  suggestProject: postSuggestion("suggestProject", origin),
  suggestVideo: postSuggestion("suggestVideo", origin),
});

export const registerSuggestionTools = (
  context: WebMcpContext,
  signal: AbortSignal,
  origin: string
) => suggestionWebMcp.register(context, suggestionInvokers(origin), { signal });
