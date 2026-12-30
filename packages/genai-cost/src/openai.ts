import { Predicate, Result, Schema } from "effect";

import { Count, fieldName, refuse } from "./schemas.js";
import type { CostRefused, Input } from "./schemas.js";

const optional = Schema.optionalKey(Schema.NullOr(Count));

const cached = { cached_tokens: optional, cache_write_tokens: optional };

const split = Schema.Struct({ ttl_30m_tokens: Count, ttl_12h_tokens: Count });

const shared = {
  total_tokens: Count,
  service_tier: Schema.optionalKey(Schema.Unknown),
};

const responses = Schema.decodeUnknownResult(
  Schema.Struct({
    ...shared,
    input_tokens: Count,
    output_tokens: Count,
    input_tokens_details: Schema.Struct({
      ...cached,
      cache_write_tokens_details: Schema.optionalKey(Schema.NullOr(split)),
    }),
    output_tokens_details: Schema.Struct({ reasoning_tokens: Count }),
  })
);

const text = { audio_tokens: optional, text_tokens: optional };

const chat = Schema.decodeUnknownResult(
  Schema.Struct({
    ...shared,
    prompt_tokens: Count,
    completion_tokens: Count,
    prompt_tokens_details: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({ ...cached, ...text, image_tokens: optional })
      )
    ),
    completion_tokens_details: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          ...text,
          reasoning_tokens: optional,
          accepted_prediction_tokens: optional,
          rejected_prediction_tokens: optional,
        })
      )
    ),
  })
);

const record = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

const extraFields = (
  source: Input["usage"],
  known: Input["usage"],
  path = ""
): Result.Result<string[], CostRefused> =>
  Result.gen(function* inspectDetails() {
    const missing: string[] = [];

    for (const [key, value] of Object.entries(source)) {
      const name = `${path}${key}`;

      if (!Object.hasOwn(known, key)) {
        if (value !== null) {
          return yield* refuse(
            "InvalidUsage",
            `Unknown usage field ${fieldName(name)} could change the bill`,
            "verify the source and use a supported `usage` version"
          );
        }

        missing.push(name);
      } else if (
        key !== "service_tier" &&
        record(value) &&
        record(known[key])
      ) {
        missing.push(...(yield* extraFields(value, known[key], `${name}.`)));
      }
    }

    return missing;
  });

const checkCompletion = (raw: Result.Result.Success<ReturnType<typeof chat>>) =>
  Result.gen(function* checkBreakdown() {
    const prediction = raw.completion_tokens_details ?? {};
    const prompt = raw.prompt_tokens_details ?? {};
    const reasoning = prediction.reasoning_tokens;
    const input = raw.prompt_tokens;
    const output = raw.completion_tokens;

    const hidden =
      (reasoning ?? 0) + (prediction.rejected_prediction_tokens ?? 0);

    const visible = prediction.text_tokens ?? output;

    if ((prompt.audio_tokens ?? 0) > 0 || (prediction.audio_tokens ?? 0) > 0) {
      return yield* refuse(
        "AudioTokens",
        "Audio has no separate rate",
        "supply text-only `usage`"
      );
    }

    if ((prompt.image_tokens ?? 0) > 0) {
      return yield* refuse(
        "ImageTokens",
        "Images have no separate rate",
        "supply text-only `usage`"
      );
    }

    if (
      (prompt.text_tokens ?? input) !== input ||
      (visible !== output && visible + hidden !== output) ||
      (prediction.accepted_prediction_tokens ?? 0) + hidden > output
    ) {
      return yield* refuse(
        "ImpossibleCounts",
        "OpenAI subtotals do not reconcile",
        "check `total_tokens` and both breakdowns"
      );
    }

    return reasoning;
  });

export const parseOpenAI = ({ format, provider, usage }: Input) =>
  Result.gen(function* decodeUsage() {
    if (provider !== "openai") {
      return yield* refuse(
        "IdentityMismatch",
        "The format requires OpenAI",
        "check `provider` and `format`"
      );
    }

    const parsed = format === "responses" ? responses(usage) : chat(usage);

    if (Predicate.isTagged(parsed, "Failure")) {
      return yield* refuse(
        "InvalidUsage",
        "Missing or malformed OpenAI counts",
        "check `usage` against the selected version"
      );
    }

    const raw = parsed.success;
    const notReported = yield* extraFields(usage, raw);

    const { input, output, details, durations, reasoning } =
      "input_tokens" in raw
        ? {
            input: raw.input_tokens,
            output: raw.output_tokens,
            details: raw.input_tokens_details,
            durations: raw.input_tokens_details.cache_write_tokens_details,
            reasoning: raw.output_tokens_details.reasoning_tokens,
          }
        : {
            input: raw.prompt_tokens,
            output: raw.completion_tokens,
            details: raw.prompt_tokens_details,
            durations: undefined,
            reasoning: yield* checkCompletion(raw),
          };

    if (input + output !== raw.total_tokens) {
      return yield* refuse(
        "ImpossibleCounts",
        "OpenAI input plus output does not equal the reported total",
        "check `total_tokens`"
      );
    }

    return {
      modelSource: "caller" as const,
      notReported,
      input,
      output,
      reasoning,
      read: details?.cached_tokens,
      write: details?.cache_write_tokens,
      split: durations
        ? { short: durations.ttl_30m_tokens, long: durations.ttl_12h_tokens }
        : undefined,
    };
  });
