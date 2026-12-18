// @effect-diagnostics anyUnknownInErrorContext:off unsafeEffectTypeAssertion:off missingEffectContext:off -- See to-toolkit.ts: a projection over a heterogeneous list erases error and requirement types at the boundary and recovers them for callers.
import type { Layer } from "effect";
import { Context, Effect, Match, Schema, Tracer } from "effect";
import { Tool, Toolkit } from "effect/ai";

import {
  AuthorizationDenied,
  CurrentSurface,
  InvocationGrant,
} from "./authorize.js";
import type { AuthorizationRequest } from "./authorize.js";
import {
  catalogEntryOf,
  discoverCatalog,
  toCatalog,
  toSignatureLines,
  toTypeScript,
} from "./catalog-model.js";
import type { Catalog } from "./catalog-model.js";
import { defineContract, failureSchemaOf } from "./contract.js";
import type {
  AnyCapability,
  ApprovalRequirement,
  ContractOf,
  FailureSchemaOf,
  RequirementsOf,
} from "./contract.js";
import { projectDiscovery } from "./discovery.js";
import { ExecuteFailure } from "./execute-error.js";
import { implement } from "./implement.js";
import {
  addressOf,
  capabilityOf,
  checkGuestPaths,
  checkMountSurface,
  reservedGuestSegment,
} from "./mount-address.js";
import type { Projectable, Unmount } from "./mount-address.js";
import { resolveLimits } from "./sandbox-limits-schema.js";
import { Sandbox } from "./sandbox-port.js";
import type {
  Invoke,
  InvokeOutcome,
  SandboxLimits,
} from "./sandbox-service.js";
import { wireFailureSchema } from "./wire-failure.js";

export const SearchMatch = Schema.Struct({
  description: Schema.String,
  name: Schema.String,
  score: Schema.Finite,
  signature: Schema.String,
});

export const SearchResult = Schema.Struct({
  matches: Schema.Array(SearchMatch),
  next: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ offset: Schema.Int }))
  ),
  offset: Schema.optionalKey(Schema.Int),
  remaining: Schema.optionalKey(Schema.Int),
  total: Schema.Int,
});

export const ExecuteInput = Schema.Struct({
  code: Schema.String,
  input: Schema.optionalKey(Schema.Json),
});

export const ExecuteResult = Schema.Struct({
  logs: Schema.Array(Schema.String),
  result: Schema.Json,
  toolCalls: Schema.optionalKey(Schema.Array(Schema.String)),
  truncated: Schema.optionalKey(Schema.Boolean),
});

const SearchInput = Schema.Struct({
  limit: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  offset: Schema.optional(Schema.Natural),
  query: Schema.String,
});

const search = Tool.make("search", {
  description:
    "Find capabilities by intent. Returns each match's TypeScript signature for the `tools` object available to `execute`. Call this before `execute` when unsure what exists.",
  parameters: SearchInput,
  success: SearchResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Idempotent, true);

const searchPage = Effect.fnUntraced(function* searchCatalogPage(
  catalog: Catalog,
  query: string,
  limit: number,
  offset: number
) {
  const loaded = import("./catalog-search.js");

  const { searchCatalog } = yield* Effect.promise(
    loaded.finally.bind(loaded, undefined)
  );

  const all = searchCatalog(catalog, query, Number.MAX_SAFE_INTEGER);
  const matches = all.slice(offset, offset + limit);
  const remaining = Math.max(0, all.length - offset - matches.length);

  return {
    matches,
    next: remaining > 0 ? { offset: offset + matches.length } : null,
    offset,
    remaining,
    total: catalog.capabilities.length,
  };
});

const executeIntro =
  "Run a JavaScript program against the capabilities. TypeScript annotations are erased, not checked. Syntax errors report one-based line and column. The program is the body of an async function with `tools` in scope; `return` a JSON value to get it back, and `console.log` is captured into `logs`. Each `tools.<name>(input)` call is validated against that capability's input schema, runs on the host, and resolves with its output or rejects with its declared failure. Execution problems fail with a typed `ExecuteError` carrying kind, message, optional tag, logs, toolCalls, truncated and retry guidance. Check retry.started and retry.safe before repeating a program; wait at least retryAfterMs when supplied. `toolCalls` lists admitted calls in order. `truncated` marks output cuts. At most 8 tool calls run concurrently. Only host cancellation interrupts execution.";

const signaturesDescription = (catalog: Catalog): string =>
  [
    executeIntro,
    "",
    `The \`tools\` object (${catalog.capabilities.length} tools; keys ending in ? are optional):`,
    "",
    toSignatureLines(catalog),
    "",
    "Call `tools.$codemode.search({ query })` inside the program for a tool's full TypeScript signature.",
  ].join("\n");

const executeDescription = (
  discovery: ReturnType<typeof discoverCatalog>
): string =>
  [
    executeIntro,
    "",
    discovery.summary,
    ...(discovery.complete
      ? []
      : [
          "Call `search` first, or call `tools.$codemode.search({ query })` inside the program, to get full signatures for missing capabilities. Repeat the same query with `offset: next.offset` until `next` is null.",
        ]),
    ...(discovery.declarations === ""
      ? []
      : [
          "",
          "The `tools` object:",
          "",
          "```ts",
          discovery.declarations.trimEnd(),
          "```",
        ]),
  ].join("\n");

export type DeclarationPlacement = "inline" | "search" | "signatures";

export type StaticSurfaceNotes = readonly string[];

const surfaceNotes = (notes: StaticSurfaceNotes = []) => {
  const text = notes
    .map((note) => note.trim())
    .filter(Boolean)
    .join("\n\n");

  if (text.length > 2048) {
    throw new RangeError(
      "The execute description has more than 2048 characters of notes. Static guidance must stay small and never include request data. Fix: shorten the composition root's `notes` and link to the SDK."
    );
  }

  return text;
};

export interface CodeModeHost {
  readonly caller: string;
  readonly visible: (contract: AnyCapability["contract"]) => boolean;
  readonly authorize: (request: {
    readonly caller: string;
    readonly contract: AnyCapability["contract"];
    readonly input: unknown;
  }) => Effect.Effect<"allow" | "deny">;
}

export interface ExecuteOptions extends SandboxLimits {
  readonly host?: CodeModeHost;
  readonly purposes?: ReadonlyMap<string, string>;
  readonly pathFor?: (name: string) => string;
  readonly declarations?: DeclarationPlacement | undefined;
  readonly notes?: StaticSurfaceNotes | undefined;
  readonly catalogBudget?: number | undefined;
}

export interface CodeModeOptions extends ExecuteOptions {
  readonly searchLimit?: number | undefined;
}

type GuestEntry = Projectable<"code-mode">;

type NeedsApprovalOf<Caps extends readonly GuestEntry[]> =
  true extends ContractOf<Unmount<Caps[number]>>["needsApproval"]
    ? boolean
    : false;

export interface CodeModeProjection<Caps extends readonly GuestEntry[]> {
  readonly catalog: Catalog;
  readonly declarations: string;
  readonly toolkit: Toolkit.Toolkit<{
    readonly search: typeof search;
    readonly execute: Tool.Tool<
      "execute",
      {
        readonly parameters: typeof ExecuteInput;
        readonly success: typeof ExecuteResult;
        readonly failure: FailureSchemaOf<
          typeof ExecuteFailure,
          NeedsApprovalOf<Caps>
        >;
        readonly failureMode: "error";
      }
    >;
  }>;
  readonly layer: Layer.Layer<
    Tool.HandlersFor<CodeModeProjection<Caps>["toolkit"]["tools"]>,
    never,
    RequirementsOf<Caps> | ApprovalRequirement<NeedsApprovalOf<Caps>> | Sandbox
  >;
}

const validateCaller = (host?: CodeModeHost) => {
  if (host !== undefined && host.caller.trim() === "") {
    throw new RangeError(
      "Invalid code mode caller. An admission key cannot be blank. Fix: supply a nonempty `caller`."
    );
  }
};

export const invokerFor = <const Caps extends readonly AnyCapability[]>(
  capabilities: Caps,
  aliases: ReadonlyMap<string, string> = new Map(),
  host?: CodeModeHost
) => {
  validateCaller(host);

  return grantInvoker<RequirementsOf<Caps>>(capabilities, aliases, host);
};

const grantInvoker = <Requirements>(
  capabilities: readonly AnyCapability[],
  aliases: ReadonlyMap<string, string> = new Map(),
  host?: CodeModeHost,
  discovery?: AnyCapability,
  markWrite: Effect.Effect<void> = Effect.void,
  mounted?: ReadonlyMap<string, AnyCapability>
): Effect.Effect<Invoke, never, Requirements> =>
  Effect.gen(function* buildInvoker() {
    const diagnostics = import("./sandbox-diagnostic.js");

    const { toolDiagnostic } = yield* Effect.promise(
      diagnostics.finally.bind(diagnostics, undefined)
    );

    const invocation = import("./sandbox-invoke.js");

    const { invokeFailure } = yield* Effect.promise(
      invocation.finally.bind(invocation, undefined)
    );

    const context = yield* Effect.context<Requirements>();
    const callParent = Context.pick(Tracer.ParentSpan);

    const byName = new Map(mounted);

    if (mounted === undefined) {
      for (const item of capabilities) {
        if (host?.visible(item.contract) ?? true) {
          byName.set(item.contract.name, item);
        }
      }
    }

    if (discovery !== undefined) {
      byName.set("$codemode.search", discovery);
    }

    const invoke: Invoke = (name, input) => {
      const item = byName.get(aliases.get(name) ?? name);

      if (
        item === undefined ||
        (mounted !== undefined &&
          item !== discovery &&
          host?.visible(item.contract) === false)
      ) {
        return Effect.succeed(
          invokeFailure("UnknownCapability", `No capability named ${name}`)
        );
      }

      // SAFETY: `AnyCapability` erased this capability's requirements to `unknown`; they are a subset of `Requirements` from the input capabilities, which `context` carries. The input is decoded by its schema first.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Projection callers supply RequirementsOf for the same capabilities.
      const run = item.handler as (
        // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the sandbox decodes the input with the capability schema before this handler runs.
        input: unknown
      ) => Effect.Effect<unknown, unknown, Requirements>;

      const { contract } = item;

      const grant = {
        capabilityName: contract.name,
        authorize: Effect.fn("CodeMode.authorizeCall")(
          (request: AuthorizationRequest) =>
            host === undefined || item === discovery
              ? Effect.void
              : host
                  .authorize({
                    caller: host.caller,
                    contract,
                    input: request.input,
                  })
                  .pipe(
                    Effect.flatMap((decision) =>
                      decision === "allow"
                        ? Effect.void
                        : Effect.fail(
                            AuthorizationDenied.refusal(
                              contract.name,
                              "forbidden"
                            )
                          )
                    )
                  )
        ),
        onStart:
          contract.annotations.readOnly && !contract.annotations.destructive
            ? Effect.void
            : markWrite,
      };

      const encodeOutput = Schema.encodeUnknownEffect(item.contract.output);

      const encodeFailure = Schema.encodeUnknownEffect(
        wireFailureSchema(failureSchemaOf(item.contract))
      );

      return Schema.decodeUnknownEffect(item.contract.input, {
        onExcessProperty: "error",
      })(input).pipe(
        Effect.matchEffect({
          onFailure: () =>
            Effect.succeed(
              invokeFailure(
                "InvalidInput",
                `Capability input is invalid. The accepted fields are ${Object.keys(item.contract.input.fields).join(", ") || "none"}. Fix: check the signature with \`search\`.`
              )
            ),
          onSuccess: (decoded) =>
            run(decoded).pipe(
              Effect.provideService(CurrentSurface, "code-mode"),
              Effect.provideService(InvocationGrant, grant),
              Effect.updateContext((active: Context.Context<never>) =>
                Context.mergeAll(active, context, callParent(active))
              ),
              Effect.matchEffect({
                onFailure: (error) =>
                  Schema.is(AuthorizationDenied)(error)
                    ? Effect.succeed(
                        invokeFailure(
                          "PermissionDenied",
                          "Permission denied. This action is unavailable. Fix: choose an allowed tool with `search`."
                        )
                      )
                    : encodeFailure(error).pipe(
                        Effect.map((encoded): InvokeOutcome => ({
                          diagnostic: toolDiagnostic(encoded),
                          error: encoded,
                          ok: false,
                        })),
                        Effect.orElseSucceed(() =>
                          invokeFailure(
                            "UnencodableFailure",
                            "Capability failure does not match its declared schema"
                          )
                        )
                      ),
                onSuccess: (output) =>
                  encodeOutput(output).pipe(
                    Effect.map((value): InvokeOutcome => ({
                      ok: true,
                      value,
                    })),
                    Effect.orElseSucceed(() =>
                      invokeFailure(
                        "UnencodableOutput",
                        "Capability output does not match its declared schema"
                      )
                    )
                  ),
              })
            ),
        })
      );
    };

    return invoke;
  });

const invalidPath = () =>
  new RangeError(
    "Invalid code mode path. Names must be unique, unambiguous and non-reserved. Fix: provide distinct identifiers in `pathFor` and contract names."
  );

const guestPathsOf = (
  entries: readonly GuestEntry[],
  pathFor: ExecuteOptions["pathFor"]
) => {
  if (pathFor !== undefined) {
    throw new RangeError(
      "Mounted code-mode entries cannot use legacy aliases. Legacy aliases also retain the flat names. Fix: remove `pathFor` and use only the composed names."
    );
  }

  const paths = entries.map(addressOf);
  checkGuestPaths(paths);

  for (const path of paths) {
    if (
      path.length > 160 ||
      path === "codemode.search" ||
      path.split(".").some(reservedGuestSegment)
    ) {
      throw invalidPath();
    }
  }
};

export const toExecuteCapability = <const Caps extends readonly GuestEntry[]>(
  capabilities: Caps,
  options?: ExecuteOptions
) => {
  const limits = resolveLimits(options ?? {});

  const host = options?.host;

  validateCaller(host);

  if (capabilities.length === 0) {
    throw new RangeError(
      "No code-mode capabilities selected. An empty view has no guest tools. Fix: omit `execute` or pick a code-mode capability."
    );
  }

  const strict = checkMountSurface("code-mode", capabilities);
  const pathFor = options?.pathFor;

  if (strict) {
    guestPathsOf(capabilities, pathFor);
  }

  const addressed = capabilities
    .map((entry) => [addressOf(entry), capabilityOf(entry)] as const)
    .filter(([, { contract }]) => host?.visible(contract) ?? true);

  const visible = addressed.map(([, capability]) => capability);

  const catalog: Catalog = {
    version: "1",
    capabilities: addressed.map(([name, { contract }]) =>
      catalogEntryOf(contract, name)
    ),
  };

  const flat = new Set(catalog.capabilities.map((entry) => entry.name));

  for (const name of flat) {
    if (
      name === "codemode.search" ||
      name.split(".").some(reservedGuestSegment)
    ) {
      throw invalidPath();
    }
  }

  const aliases = new Map<string, string>();

  const paths = catalog.capabilities.map((entry) => {
    if (pathFor === undefined) {
      return entry;
    }

    const path = pathFor(entry.name);
    const parts = path.split(".");
    const root = parts[0] ?? "";

    if (
      path.length > 160 ||
      path === "codemode.search" ||
      parts.some(
        (part) =>
          reservedGuestSegment(part) || !/^[$A-Z_a-z][$\w]*$/u.test(part)
      ) ||
      aliases.has(path) ||
      (flat.has(path) && path !== entry.name) ||
      (parts.length > 1 && flat.has(root))
    ) {
      throw invalidPath();
    }

    aliases.set(path, entry.name);

    return { ...entry, name: path };
  });

  const project = () =>
    projectDiscovery({ version: "1", capabilities: paths }, options?.purposes);

  const discovery = strict || pathFor !== undefined ? project() : undefined;
  const names = [...new Set([...flat, ...aliases.keys()])];
  const mounted = strict ? new Map(addressed) : undefined;

  const declarations =
    discovery === undefined
      ? toTypeScript(catalog)
      : toTypeScript(
          {
            ...catalog,
            capabilities: strict
              ? []
              : catalog.capabilities.filter(
                  (entry) =>
                    !aliases.has(entry.name) || entry.name.includes(".")
                ),
          },
          [
            ...paths,
            ...toCatalog([discovery.search]).capabilities.map((entry) => ({
              ...entry,
              name: "$codemode.search",
            })),
          ]
        );

  const standardDescription = () =>
    options?.declarations === "signatures"
      ? signaturesDescription(catalog)
      : executeDescription(
          discoverCatalog(
            catalog,
            options?.catalogBudget ??
              Match.value(options?.declarations).pipe(
                Match.when("inline", () => Number.MAX_SAFE_INTEGER),
                Match.when("search", () => 0),
                Match.orElse(() => 2000)
              )
          )
        );

  const placed = Match.value({
    discovery: discovery !== undefined,
    strict,
  }).pipe(
    Match.when({ strict: true }, () =>
      [
        executeIntro,
        "Mounted tools use `tools.namespace.leaf`. Find paths with `tools.$codemode.search({query})` inside the program.",
      ].join("\n")
    ),
    Match.when({ discovery: false }, standardDescription),
    Match.orElse(() =>
      [
        executeIntro,
        "Pass JSON separately as `input`. Find paths with `codemode.search`, request full declarations with `codemode.describe` or call `tools.$codemode.search({query})` inside the program.",
      ].join("\n")
    )
  );

  const notes = surfaceNotes(options?.notes);
  const description = notes === "" ? placed : `${placed}\n\n${notes}`;

  const discoverySearch = implement(
    defineContract("$codemode.search", {
      annotations: { idempotent: true, readOnly: true },
      description: "Search available code-mode capability signatures",
      failure: Schema.Never,
      input: SearchInput,
      output: SearchResult,
    }),
    ({ limit, offset, query }) =>
      searchPage(catalog, query, limit ?? 5, offset ?? 0)
  );

  const hasApproval =
    visible.every((item) => item.contract.authorization === undefined) &&
    visible.some((item) => item.contract.needsApproval);

  // SAFETY: A visible subset can require approval only if at least one original contract does.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the runtime subset narrows the static approval requirement.
  const needsApproval = hasApproval as NeedsApprovalOf<Caps>;

  const executeContract = defineContract("execute", {
    annotations: {
      destructive: visible.some(
        (item) => item.contract.annotations.destructive
      ),
      openWorld: visible.some((item) => item.contract.annotations.openWorld),
      readOnly: visible.every((item) => item.contract.annotations.readOnly),
    },
    description,
    failure: ExecuteFailure,
    guide: { measure: false },
    input: ExecuteInput,
    needsApproval,
    output: ExecuteResult,
  });

  const capability = implement(
    executeContract,
    Effect.fn("CodeMode.execute")(function* execute({ code, input }) {
      const runtime = import("./execute-run.js");

      const { executeRun } = yield* Effect.promise(
        runtime.finally.bind(runtime, undefined)
      );

      const lookup = discovery?.search ?? discoverySearch;

      return yield* executeRun({
        code,
        data: input ?? null,
        caller: host?.caller ?? "anonymous",
        names,
        limits,
        invoke: (markWrite) =>
          grantInvoker<RequirementsOf<Caps>>(
            visible,
            aliases,
            host,
            lookup,
            markWrite,
            mounted
          ),
      });
    })
  );

  return {
    capability,
    catalog,
    declarations,
    get discovery() {
      return discovery ?? project();
    },
  } as const;
};

export const toCodeMode = <const Caps extends readonly GuestEntry[]>(
  capabilities: Caps,
  options?: CodeModeOptions
): CodeModeProjection<Caps> => {
  const executeProjection = toExecuteCapability(capabilities, options);
  const { catalog, declarations } = executeProjection;
  const searchLimit = options?.searchLimit ?? 5;

  const execute = Tool.make("execute", {
    description: executeProjection.capability.contract.description,
    failure: failureSchemaOf(executeProjection.capability.contract),
    needsApproval: executeProjection.capability.contract.needsApproval,
    parameters: ExecuteInput,
    success: ExecuteResult,
  })
    .annotate(
      Tool.Readonly,
      executeProjection.capability.contract.annotations.readOnly
    )
    .annotate(
      Tool.Destructive,
      executeProjection.capability.contract.annotations.destructive
    )
    .annotate(
      Tool.OpenWorld,
      executeProjection.capability.contract.annotations.openWorld
    );

  const toolkit = Toolkit.make(search, execute);

  const layer = toolkit.toLayer(
    Effect.gen(function* buildCodeModeHandlers() {
      const context = yield* Effect.context<
        RequirementsOf<Caps> | ApprovalRequirement<NeedsApprovalOf<Caps>>
      >();

      const sandbox = yield* Sandbox;

      return toolkit.of({
        execute: (input) =>
          executeProjection.capability
            .handler(input)
            .pipe(
              Effect.provideService(Sandbox, sandbox),
              Effect.provideContext(context)
            ),
        search: ({ limit, offset, query }) =>
          searchPage(catalog, query, limit ?? searchLimit, offset ?? 0),
      });
    })
  );

  return { catalog, declarations, layer, toolkit };
};
