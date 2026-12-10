import { Effect, Option, Schema } from "effect";
import type { JsonSchema } from "effect";

import { failureSchemaOf } from "./contract.js";
import type { AnyContract, PlainSchema } from "./contract.js";
import { emptyInputJsonSchema, hasNoInputFields } from "./tool-input-schema.js";
import { WebMcpRegistrationFailed } from "./web-mcp-registration-failed.js";

export { WebMcpRegistrationFailed } from "./web-mcp-registration-failed.js";

export interface WebMcpTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchema.JsonSchema;
  readonly outputSchema: JsonSchema.JsonSchema;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly consequentialHint: boolean;
    readonly untrustedContentHint: boolean;
  };
  readonly execute: (
    input: Schema.Json | undefined,
    options?: { readonly signal?: AbortSignal }
  ) => Promise<Schema.Json>;
}

export interface WebMcpContext {
  readonly registerTool: (
    tool: WebMcpTool,
    options: { readonly signal: AbortSignal }
  ) => void | Promise<void>;
}

type Invokers<Contracts extends readonly AnyContract[]> = {
  readonly [C in Contracts[number] as C["name"]]: (
    input: C["input"]["Type"]
  ) => Effect.Effect<C["output"]["Type"], unknown>;
};

export class WebMcpAnswerFailed extends Schema.TaggedError<
  WebMcpAnswerFailed,
  { readonly brand: unique symbol }
>()("WebMcpAnswerFailed", {
  message: Schema.String,
  tool: Schema.String,
}) {}

export const webMcpMessages = {
  invalidName: (name: string) =>
    `WebMCP tool name ${name} is invalid. Browsers accept 1 to 128 ASCII letters, digits, "_", "-" and ".". Fix: pass \`pageTool\` a name such as \`page.read\`.`,
  missingInvoker: (name: string) =>
    `No WebMCP invoker for ${name}. Each registered contract needs an invoker under its name. Fix: add \`${name}\` to the invokers passed to \`register\` or \`registerPage\`.`,
  unknownForm: (name: string) =>
    `No public contract is named ${name}. A declarative form is answered only through a contract. Fix: set the form's \`toolname\` to a name in \`webMcpContracts\`.`,
};

const readArguments = Schema.decodeUnknownEffect(
  Schema.NullishOr(Schema.Record(Schema.String, Schema.Json))
);

export const webMcpToolNamePattern = /^[A-Za-z0-9_.-]{1,128}$/u;

export interface PageTool<C extends AnyContract = AnyContract> {
  readonly contract: C;
  readonly name: string;
  readonly description: string;
  readonly title?: string;
  readonly bound: {
    readonly [K in keyof C["input"]["fields"]]?: Schema.Json;
  };
}

export const pageTool = <C extends AnyContract>(
  contract: C,
  tool: Omit<PageTool<C>, "contract">
): PageTool<C> => ({ ...tool, contract });

interface ToolFace {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchema.JsonSchema;
  readonly bound: Schema.JsonObject;
}

const jsonSchema = (schema: PlainSchema) => {
  const root = Schema.toCodecJson(schema).ast;

  const { schema: rootSchema, definitions } = Schema.toJsonSchemaDocument(
    schema,
    {
      referencePolicy: ({ ast, identifier, occurrences }) =>
        ast === root && occurrences === 1 ? undefined : identifier,
    }
  );

  const ref = rootSchema.$ref;

  const inline =
    Schema.is(Schema.String)(ref) && ref.startsWith("#/$defs/")
      ? (definitions[
          ref.slice(8).replaceAll("~1", "/").replaceAll("~0", "~")
        ] ?? rootSchema)
      : rootSchema;

  return Object.keys(definitions).length === 0
    ? inline
    : { ...inline, $defs: definitions };
};

const decodeFailureText = Schema.decodeUnknownOption(
  Schema.Struct({
    message: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
  })
);

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This boundary checks the erased failure against the contract before exposing public text.
const publicFailure = (contract: AnyContract, failure: unknown) => {
  if (Schema.is(Schema.toType(failureSchemaOf(contract)))(failure)) {
    const text = decodeFailureText(failure);

    if (Option.isSome(text)) {
      const { message, reason } = text.value;

      return new Error(
        message !== undefined && message !== ""
          ? message
          : (reason ?? `${contract.name} failed.`)
      );
    }
  }

  return new Error(`${contract.name} failed.`);
};

const contractFace = (contract: AnyContract): ToolFace => ({
  bound: {},
  description: contract.description,
  inputSchema: hasNoInputFields(contract)
    ? emptyInputJsonSchema
    : jsonSchema(contract.input),
  name: contract.name,
  title: contract.annotations.title ?? contract.name,
});

const pageFace = ({ bound, contract, description, name, title }: PageTool) => {
  const boundFields = Object.fromEntries(
    Object.entries(bound).flatMap(([field, value]) =>
      value === undefined ? [] : [[field, value]]
    )
  );

  const remaining = Schema.Struct(
    Object.fromEntries(
      Object.entries(contract.input.fields).filter(
        ([field]) => !Object.hasOwn(boundFields, field)
      )
    )
  );

  return {
    bound: boundFields,
    description,
    inputSchema:
      Object.keys(remaining.fields).length === 0
        ? emptyInputJsonSchema
        : jsonSchema(remaining),
    name,
    title: title ?? contract.annotations.title ?? name,
  } satisfies ToolFace;
};

type ErasedInvoker = (
  input: AnyContract["input"]["Type"]
) => Effect.Effect<unknown, unknown>;

const toTool = (
  contract: AnyContract,
  face: ToolFace,
  call: ErasedInvoker,
  pageSignal: AbortSignal
): WebMcpTool => {
  const consequential =
    contract.needsApproval ||
    contract.annotations.destructive ||
    !contract.annotations.readOnly;

  const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(contract.input));

  const encode = Schema.encodeUnknownEffect(
    Schema.toCodecJson(contract.output)
  );

  return {
    annotations: {
      consequentialHint: consequential,
      readOnlyHint: !consequential,
      untrustedContentHint: contract.annotations.openWorld,
    },
    description: face.description,
    execute: (input, options) => {
      const signal =
        options?.signal === undefined
          ? pageSignal
          : AbortSignal.any([pageSignal, options.signal]);

      return Effect.runPromise(
        readArguments(input).pipe(
          Effect.map((supplied) =>
            Object.fromEntries([
              ...Object.entries(supplied ?? {}),
              ...Object.entries(face.bound),
            ])
          ),
          Effect.flatMap(decode),
          Effect.flatMap((decoded) =>
            // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Each erased RPC error is checked against the matching contract before it reaches the browser.
            call(decoded).pipe(
              Effect.mapError((failure) => publicFailure(contract, failure))
            )
          ),
          Effect.flatMap(encode)
        ),
        { signal }
      );
    },
    inputSchema: face.inputSchema,
    name: face.name,
    outputSchema: jsonSchema(contract.output),
    title: face.title,
  };
};

const invokerFor = <Contracts extends readonly AnyContract[]>(
  call: Invokers<Contracts>,
  contract: AnyContract
) => {
  // SAFETY: Every keyed invoker accepts the decoded input of the matching contract; the lookup erases that correlation.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- This projection recovers a keyed invoker at the same contract's decoding boundary.
  const invokers = call as Readonly<Record<string, ErasedInvoker | undefined>>;
  const invoke = invokers[contract.name];

  return invoke === undefined
    ? Effect.die(new Error(webMcpMessages.missingInvoker(contract.name)))
    : Effect.succeed(invoke);
};

const invalidName = (name: string) =>
  new Error(webMcpMessages.invalidName(name));

const registerAll = (
  modelContext: WebMcpContext,
  tools: Effect.Effect<readonly WebMcpTool[]>,
  signal: AbortSignal
) =>
  Effect.suspend(() =>
    signal.aborted
      ? Effect.void
      : tools.pipe(
          Effect.flatMap((built) =>
            Effect.forEach(
              built,
              (tool) =>
                webMcpToolNamePattern.test(tool.name)
                  ? Effect.tryPromise({
                      catch: (cause) =>
                        new WebMcpRegistrationFailed({
                          cause,
                          tool: tool.name,
                        }),
                      try: () =>
                        Promise.resolve(
                          modelContext.registerTool(tool, { signal })
                        ),
                    })
                  : Effect.die(invalidName(tool.name)),
              { discard: true }
            )
          )
        )
  );

export const toWebMcp = <const Contracts extends readonly AnyContract[]>(
  contracts: Contracts
) => {
  const contractTool = (
    call: Invokers<Contracts>,
    contract: AnyContract,
    signal: AbortSignal
  ) =>
    invokerFor(call, contract).pipe(
      Effect.map((invoke) =>
        toTool(contract, contractFace(contract), invoke, signal)
      )
    );

  return {
    answer: (
      call: Invokers<Contracts>,
      name: string,
      input: Schema.JsonObject,
      signal: AbortSignal
    ) =>
      Effect.suspend(() => {
        const contract = contracts.find((entry) => entry.name === name);

        return contract === undefined
          ? Effect.fail(
              new WebMcpAnswerFailed({
                message: webMcpMessages.unknownForm(name),
                tool: name,
              })
            )
          : contractTool(call, contract, signal).pipe(
              Effect.flatMap((tool) =>
                Effect.tryPromise({
                  catch: (cause) =>
                    new WebMcpAnswerFailed({
                      message:
                        cause instanceof Error
                          ? cause.message
                          : `${name} failed.`,
                      tool: name,
                    }),
                  try: () => tool.execute(input, { signal }),
                })
              )
            );
      }),
    register: (
      modelContext: WebMcpContext,
      call: Invokers<Contracts>,
      {
        declared = new Set<string>(),
        signal,
      }: {
        readonly signal: AbortSignal;
        readonly declared?: ReadonlySet<string>;
      }
    ) =>
      registerAll(
        modelContext,
        Effect.all(
          contracts
            .filter((contract) => !declared.has(contract.name))
            .map((contract) => contractTool(call, contract, signal))
        ),
        signal
      ),
    registerPage: (
      modelContext: WebMcpContext,
      call: Invokers<Contracts>,
      pages: readonly PageTool<Contracts[number]>[],
      { signal }: { readonly signal: AbortSignal }
    ) =>
      registerAll(
        modelContext,
        Effect.all(
          pages.map((page) =>
            invokerFor(call, page.contract).pipe(
              Effect.map((invoke) =>
                toTool(page.contract, pageFace(page), invoke, signal)
              )
            )
          )
        ),
        signal
      ),
  };
};
