import { Predicate, Result, Schema } from "effect";

import { parseOpenAI } from "./openai.js";
import { Count, fieldName, refuse } from "./schemas.js";
import type { Input } from "./schemas.js";

const Cache = Schema.optionalKey(Schema.NullOr(Count));

const Split = Schema.Struct({
  ephemeral_5m_input_tokens: Count,
  ephemeral_1h_input_tokens: Count,
});

const emptyIterations = Schema.is(Schema.NullOr(Schema.Tuple([])));

const Raw = Schema.Struct({
  iterations: Schema.optionalKey(Schema.Unknown),
  fallback_credit: Schema.optionalKey(Schema.Unknown),
  input_tokens: Count,
  output_tokens: Count,
  cache_read_input_tokens: Cache,
  cache_creation_input_tokens: Cache,
  cache_creation: Schema.optionalKey(Schema.NullOr(Split)),
  output_tokens_details: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ thinking_tokens: Count }))
  ),
  service_tier: Schema.optionalKey(Schema.Unknown),
  speed: Schema.optionalKey(Schema.Unknown),
  inference_geo: Schema.optionalKey(Schema.Unknown),
  server_tool_use: Schema.optionalKey(Schema.Unknown),
});

const Span = Schema.Struct({
  "gen_ai.provider.name": Schema.NonEmptyString,
  "gen_ai.operation.name": Schema.String,
  "gen_ai.request.model": Schema.optionalKey(Schema.NonEmptyString),
  "gen_ai.response.model": Schema.optionalKey(Schema.NonEmptyString),
  "gen_ai.usage.input_tokens": Count,
  "gen_ai.usage.output_tokens": Count,
  "gen_ai.usage.cache_read.input_tokens": Cache,
  "gen_ai.usage.cache_write.input_tokens": Cache,
  "gen_ai.usage.text.input_tokens": Schema.optionalKey(Count),
  "gen_ai.usage.text.cache_read.input_tokens": Schema.optionalKey(Count),
  "gen_ai.usage.text.output_tokens": Schema.optionalKey(Count),
  "gen_ai.usage.reasoning.output_tokens": Schema.optionalKey(Count),
});

const decodeRaw = Schema.decodeUnknownResult(Raw, {
  onExcessProperty: "error",
});

const decodeSpan = Schema.decodeUnknownResult(Span);

const decodeTools = Schema.decodeUnknownResult(
  Schema.Record(Schema.String, Count)
);

const checkTools = (
  usage: Input["usage"],
  keyName: string,
  provider: string
) => {
  const tools = decodeTools(usage[keyName]);

  if (Result.isFailure(tools)) {
    return refuse(
      "ServerTools",
      "Tool counts are invalid",
      "check `server_tool_use`"
    );
  }

  for (const [key, count] of Object.entries(tools.success)) {
    if (
      count === 0 ||
      (provider === "anthropic" && key === "web_fetch_requests")
    ) {
      continue;
    }

    if (key === "web_search_requests") {
      return refuse(
        "WebSearch",
        "Web search has a separate charge",
        "price `web_search_requests` separately"
      );
    }

    if (key === "code_execution_requests") {
      return refuse(
        "CodeExecution",
        "Code execution may require time billing",
        "verify `code_execution_requests` separately"
      );
    }

    return refuse(
      "ServerTools",
      "A tool has no rate",
      "verify `server_tool_use` separately"
    );
  }

  return Result.succeed(null);
};

const invalid = () =>
  refuse(
    "InvalidUsage",
    "The source fields or whole token counts are invalid",
    "check `usage` against the selected version"
  );

const impossible = () =>
  refuse(
    "ImpossibleCounts",
    "The token breakdown cannot fit its total",
    "reconcile `usage` with the provider totals"
  );

const operations = new Set(["chat", "generate_content", "text_completion"]);

export const isInference = (name: string) => operations.has(name);

const parseRaw = (request: Input) => {
  const notReported: string[] = [];
  const fields = Object.entries(request.usage);

  for (const [key, value] of fields) {
    if (Object.hasOwn(Raw.fields, key)) {
      continue;
    }

    if (value !== null) {
      return refuse(
        "InvalidUsage",
        `Unknown usage field ${fieldName(key)} could change the bill`,
        "verify the source and use a supported `usage` version"
      );
    }

    notReported.push(key);
  }

  const parsed = decodeRaw(
    Object.fromEntries(fields.filter(([key]) => Object.hasOwn(Raw.fields, key)))
  );

  if (Result.isFailure(parsed)) {
    return invalid();
  }

  const raw = parsed.success;

  if ("iterations" in raw && !emptyIterations(raw.iterations)) {
    return refuse(
      "Iterations",
      "Iterations may include compaction or another model",
      "supply usage with empty or null `iterations`"
    );
  }

  if ("fallback_credit" in raw && raw.fallback_credit !== null) {
    return refuse(
      "FallbackCredit",
      "Fallback credit may change the charge",
      "verify `fallback_credit` separately"
    );
  }

  if (request.provider !== "anthropic") {
    return mismatch();
  }

  return Result.succeed({
    modelSource: "caller" as const,
    notReported,
    input: raw.input_tokens,
    output: raw.output_tokens,
    read: raw.cache_read_input_tokens,
    write: raw.cache_creation_input_tokens,
    split: raw.cache_creation
      ? {
          short: raw.cache_creation.ephemeral_5m_input_tokens,
          long: raw.cache_creation.ephemeral_1h_input_tokens,
        }
      : undefined,
    reasoning: raw.output_tokens_details?.thinking_tokens,
  });
};

const mismatch = () =>
  refuse(
    "IdentityMismatch",
    "The provider or model conflicts with the usage",
    "supply the matching `provider` and `model`"
  );

export const unsupportedProvider = () =>
  refuse(
    "UnsupportedProvider",
    "The reported gen_ai.provider.name has no decoder",
    "supply an `anthropic` or `openai` inference span"
  );

const parseSpan = (request: Input) => {
  const provider = request.usage["gen_ai.provider.name"];

  if (provider !== "anthropic" && provider !== "openai") {
    return unsupportedProvider();
  }

  const api = request.usage["openai.api.type"];

  if (
    provider === "openai" &&
    Object.hasOwn(request.usage, "openai.api.type") &&
    api !== "responses" &&
    api !== "chat_completions"
  ) {
    return refuse(
      "UnsupportedUsage",
      "Unknown openai.api.type",
      "verify `openai.api.type` is responses or chat_completions"
    );
  }

  const parsed = decodeSpan(request.usage);

  if (Result.isFailure(parsed)) {
    return invalid();
  }

  const span = parsed.success;
  const textInput = span["gen_ai.usage.text.input_tokens"];
  const textRead = span["gen_ai.usage.text.cache_read.input_tokens"];
  const textOutput = span["gen_ai.usage.text.output_tokens"];

  if (
    (textInput !== undefined &&
      textInput !== span["gen_ai.usage.input_tokens"]) ||
    (textRead !== undefined &&
      textRead !== (span["gen_ai.usage.cache_read.input_tokens"] ?? 0)) ||
    (textOutput !== undefined &&
      textOutput !== span["gen_ai.usage.output_tokens"])
  ) {
    return impossible();
  }

  if (!isInference(span["gen_ai.operation.name"])) {
    return refuse(
      "NotInference",
      "This operation is not a supported inference",
      "supply a single `chat`, `generate_content` or `text_completion` span"
    );
  }

  const response = span["gen_ai.response.model"];
  const model = response ?? span["gen_ai.request.model"];

  const modelSource = () => {
    if (response !== undefined) {
      return "response" as const;
    }

    return model === undefined ? ("caller" as const) : ("request" as const);
  };

  if (
    request.provider !== span["gen_ai.provider.name"] ||
    (model !== undefined && model !== request.model)
  ) {
    return mismatch();
  }

  return Result.succeed({
    modelSource: modelSource(),
    notReported: [],
    input: span["gen_ai.usage.input_tokens"],
    output: span["gen_ai.usage.output_tokens"],
    read: span["gen_ai.usage.cache_read.input_tokens"],
    write: span["gen_ai.usage.cache_write.input_tokens"],
    split: undefined,
    reasoning: span["gen_ai.usage.reasoning.output_tokens"],
  });
};

const modifiers = [
  ["service_tier", "standard", "ServiceTier"],
  ["speed", "standard", "Speed"],
  ["inference_geo", "global", "Region"],
  ["server_tool_use", null, "ServerTools"],
] as const;

const checkModality = (usage: Input["usage"], key: string) => {
  const value = usage[key];

  const outputType =
    key === "gen_ai.output.type" || key === "gen_ai.token.modality";

  const audio = key.startsWith("gen_ai.usage.audio.");
  const image = key.startsWith("gen_ai.usage.image.");

  if ((audio || image) && value === 0) {
    return Result.succeed(true);
  }

  if (audio || (outputType && (value === "audio" || value === "speech"))) {
    return refuse(
      "AudioTokens",
      `Audio in ${fieldName(key)} has no separate rate`,
      "supply text-only `usage`"
    );
  }

  if (image || (outputType && value === "image")) {
    return refuse(
      "ImageTokens",
      `Images in ${fieldName(key)} have no separate rate`,
      "supply text-only `usage`"
    );
  }

  if (
    outputType &&
    (value === "text" || (key === "gen_ai.output.type" && value === "json"))
  ) {
    return Result.succeed(true);
  }

  if (outputType) {
    return refuse(
      "UnsupportedUsage",
      `The modality in ${fieldName(key)} has no rate`,
      "supply text-only `usage`"
    );
  }

  return Result.succeed(false);
};

const openAiGaps = [
  "background",
  "regional_processing",
  "fedramp",
  "private_inference",
  "web_search",
  "file_search",
  "containers",
];

const billingKey = (key: string) =>
  key.replaceAll(/(?<=[a-z])(?=[A-Z])/gu, "_");

const openAiBilling = (key: string) => {
  if (
    key === "container.id" ||
    key === "container.name" ||
    key === "k8s.container.name"
  ) {
    return false;
  }

  return /(?:^|[^a-z0-9])(?:tier|geo|speed|background|fed_?ramp|private_inference|regional_processing|file_search|containers?|server_tool_use)(?:$|[^a-z0-9])/iu.test(
    billingKey(key)
  );
};

const suspicious = (key: string) =>
  key !== "gen_ai.request.max_tokens" &&
  /(?:^|[^a-z0-9])(?:usage|tokens?|batch|tier|geo|speed|modalities|tool_use|web_search|code_execution)(?:$|[^a-z0-9])/iu.test(
    billingKey(key)
  );

const unsupported = (key: string) =>
  refuse(
    "UnsupportedUsage",
    `Attribute ${fieldName(key)} could change the bill`,
    "supply only supported `gen_ai` usage attributes"
  );

const openAiField = (
  { usage, format }: Input,
  key: string,
  reported: Set<string>,
  unreadAttributes: string[]
) => {
  const value = usage[key];

  if (
    key ===
    (format === "gen_ai" ? "openai.response.service_tier" : "service_tier")
  ) {
    if (value !== null) {
      if (value !== "default") {
        return refuse(
          "ServiceTier",
          `Only default in ${fieldName(key)} has standard prices`,
          "verify the response `service_tier`"
        );
      }

      reported.add("service_tier");
    }

    return Result.succeed(true);
  }

  if (format !== "gen_ai" || key === "openai.api.type") {
    return Result.succeed(true);
  }

  if (key === "openai.request.service_tier") {
    if (
      Predicate.isNullish(usage["openai.response.service_tier"]) &&
      value !== null &&
      value !== "auto" &&
      value !== "default"
    ) {
      return refuse(
        "ServiceTier",
        "openai.request.service_tier may require nonstandard pricing",
        "verify `openai.response.service_tier`"
      );
    }

    unreadAttributes.push(key);

    return Result.succeed(true);
  }

  if (key === "gen_ai.request.background" && value === false) {
    unreadAttributes.push(key);

    return Result.succeed(true);
  }

  if (openAiBilling(key)) {
    return unsupported(key);
  }

  return Result.succeed(false);
};

const supersededModel = (key: string, usage: Input["usage"]) =>
  key === "gen_ai.request.model" &&
  usage["gen_ai.response.model"] !== undefined;

const checkFields = (request: Input) => {
  const { usage, format, provider } = request;
  const reported = new Set<string>();
  const unreadAttributes: string[] = [];

  for (const [key, value] of Object.entries(usage)) {
    if (format === "gen_ai") {
      const modality = checkModality(usage, key);

      if (Result.isFailure(modality)) {
        return Result.fail(modality.failure);
      }

      if (modality.success) {
        continue;
      }
    }

    if (provider === "openai") {
      const handled = openAiField(request, key, reported, unreadAttributes);

      if (Result.isFailure(handled)) {
        return Result.fail(handled.failure);
      }

      if (handled.success) {
        continue;
      }
    }

    const modifier = modifiers.find(
      ([field]) => key === field || key.endsWith(`.${field}`)
    );

    if (modifier) {
      const [field, standard, reason] = modifier;

      if (value === null) {
        continue;
      }

      if (field === "server_tool_use") {
        const tools = checkTools(usage, key, provider);

        if (Result.isFailure(tools)) {
          return Result.fail(tools.failure);
        }
      } else if (value !== standard) {
        return refuse(
          reason,
          `Unsupported or unknown ${fieldName(key)}`,
          `supply standard text-only \`usage\` without paid tools`
        );
      }

      reported.add(field);
    } else if (format === "gen_ai") {
      if (supersededModel(key, usage)) {
        unreadAttributes.push(key);
        continue;
      }

      if (Object.hasOwn(Span.fields, key)) {
        continue;
      }

      if (suspicious(key)) {
        return unsupported(key);
      }

      unreadAttributes.push(key);
    }
  }

  return Result.succeed({
    unreadAttributes,
    notReported:
      provider === "openai"
        ? [
            ...(reported.has("service_tier") ? [] : ["service_tier"]),
            ...openAiGaps,
          ]
        : modifiers.flatMap(([field]) => (reported.has(field) ? [] : [field])),
  });
};

interface Durations {
  readonly short: number;
  readonly long: number;
}

type Duration = NonNullable<Input["writeDuration"]>;

const fromSplit = (
  split: Durations,
  stated: Input["writeDuration"],
  short: Duration,
  long: Duration,
  normalRate: boolean
) => {
  if (
    stated !== undefined &&
    ((split.short > 0 && stated !== short) ||
      (split.long > 0 && stated !== long))
  ) {
    return refuse(
      "DurationMismatch",
      "The stated duration contradicts the split",
      "correct or omit `writeDuration`"
    );
  }

  if (normalRate || (split.short > 0 && split.long > 0)) {
    return Result.succeed({
      writeDuration: null,
      durationSource: "usage",
      writeSplit: [
        { duration: short, tokens: split.short },
        { duration: long, tokens: split.long },
      ],
    } as const);
  }

  return Result.succeed({
    writeDuration: split.short > 0 ? short : long,
    durationSource: "usage",
  } as const);
};

export const duration = (
  split: Durations | undefined,
  write: number,
  request: Input,
  normalRate: boolean
) => {
  const stated = request.writeDuration;
  const openai = request.provider === "openai";
  const short = openai ? "30m" : "5m";
  const long = openai ? "12h" : "1h";

  if (stated !== undefined && stated !== short && stated !== long) {
    return refuse(
      "DurationMismatch",
      "The duration belongs to a different provider",
      "check `writeDuration` and provider"
    );
  }

  if (
    stated === "12h" &&
    (request.format === "chat_completions" ||
      request.usage["openai.api.type"] === "chat_completions")
  ) {
    return refuse(
      "DurationMismatch",
      "OpenAI documents 12-hour writes only for the Responses API",
      "check `writeDuration` or the format"
    );
  }

  if (split && split.short + split.long !== write) {
    return impossible();
  }

  if (normalRate ? !split : write === 0) {
    return Result.succeed({
      writeDuration: null,
      durationSource: "none",
    } as const);
  }

  if (split) {
    return fromSplit(split, stated, short, long, normalRate);
  }

  if (!stated) {
    return refuse(
      "UnknownDuration",
      "A write count does not identify a rate",
      "supply the verified `writeDuration`"
    );
  }

  return Result.succeed({
    writeDuration: stated,
    durationSource: "caller",
  } as const);
};

const versions = {
  anthropic: "2026-10-21",
  gen_ai: "v0.1.0",
  responses: "7.82.1",
  chat_completions: "7.82.1",
};

const parse = (request: Input) => {
  if (request.format === "anthropic") {
    return parseRaw(request);
  }

  return request.format === "gen_ai"
    ? parseSpan(request)
    : parseOpenAI(request);
};

export const normalize = (request: Input) =>
  Result.gen(function* partitionUsage() {
    const excludesCache = request.format === "anthropic";

    if (request.version !== versions[request.format]) {
      return yield* refuse(
        "UnknownVersion",
        "No decoder matches that version",
        "set `version` to the exact supported source version"
      );
    }

    const counts = yield* parse(request);
    const fields = yield* checkFields(request);

    const assumedZero = (["read", "write"] as const).filter(
      (key) => counts[key] === null || counts[key] === undefined
    );

    if (assumedZero.length > 0 && request.missingCache === "refuse") {
      return yield* refuse(
        "MissingCacheCount",
        `Unknown cache counts: ${assumedZero.join(", ")}`,
        "supply explicit totals in `usage` or verify omissions mean zero"
      );
    }

    const read = counts.read ?? 0;
    const write = counts.write ?? 0;
    const { input, output } = counts;

    if (
      (!excludesCache && read + write > input) ||
      (counts.reasoning ?? 0) > output
    ) {
      return yield* impossible();
    }

    const fresh = excludesCache ? input : input - read - write;

    return {
      buckets: { fresh, read, write, output },
      missingCache: request.missingCache,
      assumedZero,
      modelSource: counts.modelSource,
      unreadAttributes: fields.unreadAttributes,
      notReported: [...fields.notReported, ...counts.notReported],
      split: counts.split,
    };
  });
