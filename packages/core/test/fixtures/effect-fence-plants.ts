export const cleanPlant = `import { Effect } from "effect";

export const settled = Effect.fn("Canary.settled")(function* (amount: number) {
  const doubled = yield* Effect.succeed(amount * 2);

  return doubled + 1;
});
`;

export const missingSpanPlants = {
  effectFnOpportunity: `import { Effect } from "effect";

export const opportunity = (amount: number) =>
  Effect.gen(function* () {
    const doubled = yield* Effect.succeed(amount * 2);
    return doubled + 1;
  });
`,
  inferredSpan: `import { Context, Effect, Layer } from "effect";

class Ledger extends Context.Service<
  Ledger,
  { readonly total: (amount: number) => Effect.Effect<number> }
>()("@rat-stack/core/inferredSpan/Ledger") {}

export const layer = Layer.effect(
  Ledger,
  Effect.gen(function* makeLedger() {
    yield* Effect.void;

    return { total: (amount: number) => Effect.succeed(amount * 2) };
  })
);
`,
  untracedMethod: `import { Effect } from "effect";

export const helpers = {
  doubled: (amount: number) =>
    Effect.gen(function* () {
      const doubled = yield* Effect.succeed(amount * 2);
      return doubled + 1;
    }),
};
`,
} as const;

export const errorPlants = {
  anyUnknownInErrorContext: `import { Effect } from "effect";

export const loose = Effect.fn("Canary.loose")(function* () {
  return yield* Effect.fail<any>("boom");
});
`,
  asyncFunction: `export const later = async (amount: number) => amount + 1;
`,
  deterministicKeys: `import { Context } from "effect";

export class Ledger extends Context.Service<Ledger, { readonly total: number }>()(
  "Canary/Ledger"
) {}
`,
  extendsNativeError: `export class PlantedError extends Error {}
`,
  cryptoRandomUUID: `export const mint = () => crypto.randomUUID();
`,
  cryptoRandomUUIDInEffect: `import { Effect } from "effect";

export const mint = Effect.fn("Canary.mint")(function* () {
  yield* Effect.void;
  return crypto.randomUUID();
});
`,
  floatingEffect: `import { Effect } from "effect";

export const write = Effect.fn("Canary.write")(function* (
  update: Effect.Effect<void>
) {
  update;
  yield* Effect.void;
});
`,
  floatingEffectInVitest: `import { it } from "@effect/vitest";
import { Effect } from "effect";

it("never runs", () => Effect.void);
`,
  globalConsole: `export const say = (text: string) => console.log(text);
`,
  globalConsoleInEffect: `import { Effect } from "effect";

export const say = Effect.fn("Canary.say")(function* (text: string) {
  yield* Effect.void;
  console.log(text);
});
`,
  globalDate: `export const stamp = () => Date.now();
`,
  globalDateInEffect: `import { Effect } from "effect";

export const stamp = Effect.fn("Canary.stamp")(function* () {
  yield* Effect.void;
  return Date.now();
});
`,
  globalErrorInEffectCatch: `import { Effect } from "effect";

declare const toError: (cause: unknown) => Error;

export const load = Effect.try({
  catch: (cause) => toError(cause),
  try: () => 1,
});
`,
  globalErrorInEffectFailure: `import { Effect } from "effect";

export const boom = Effect.fail(new Error("boom"));
`,
  globalFetch: `export const load = (url: string) => fetch(url);
`,
  globalFetchInEffect: `import { Effect } from "effect";

export const load = Effect.fn("Canary.load")(function* (url: string) {
  return yield* Effect.promise(() => fetch(url));
});
`,
  globalRandom: `export const roll = () => Math.random();
`,
  globalRandomInEffect: `import { Effect } from "effect";

export const roll = Effect.fn("Canary.roll")(function* () {
  yield* Effect.void;
  return Math.random();
});
`,
  globalTimers: `export const later = (run: () => void) => setTimeout(run, 100);
`,
  globalTimersInEffect: `import { Effect } from "effect";

export const later = Effect.fn("Canary.later")(function* (run: () => void) {
  yield* Effect.void;
  setTimeout(run, 100);
});
`,
  instanceOfSchema: `import { Schema } from "effect";

class Person extends Schema.Class<Person>("Person")({ name: Schema.String }) {}

export const isPerson = (value: unknown) => value instanceof Person;
`,
  leakingRequirements: `import { Context, type Effect } from "effect";

class Disk extends Context.Service<
  Disk,
  { readonly write: (text: string) => Effect.Effect<void> }
>()("@rat-stack/core/leakingRequirements/Disk") {}

export class Cache extends Context.Service<
  Cache,
  {
    readonly read: Effect.Effect<string, never, Disk>;
    readonly save: () => Effect.Effect<void, never, Disk>;
  }
>()("@rat-stack/core/leakingRequirements/Cache") {}
`,
  missingEffectContext: `import { Context, Effect } from "effect";

class Ledger extends Context.Service<Ledger, { readonly total: number }>()(
  "@rat-stack/core/missingEffectContext/Ledger"
) {}

// @ts-expect-error -- planted missing requirement
export const total: Effect.Effect<number> = Ledger.pipe(Effect.map((ledger) => ledger.total));
`,
  missingEffectError: `import { type Effect, Schema } from "effect";

class Boom extends Schema.TaggedError<Boom>()("Boom", {}) {}

declare const risky: Effect.Effect<number, Boom>;

// @ts-expect-error -- planted missing error
export const safe: () => Effect.Effect<number> = () => risky;
`,
  missingLayerContext: `import { Context, type Layer } from "effect";

class Ledger extends Context.Service<Ledger, { readonly total: number }>()(
  "@rat-stack/core/missingLayerContext/Ledger"
) {}

declare const layer: Layer.Layer<Ledger, never, Ledger>;

// @ts-expect-error -- planted missing layer requirement
export const provided: Layer.Layer<Ledger> = layer;
`,
  newPromise: `export const settled = new Promise<number>((resolve) => resolve(1));
`,
  nodeBuiltinImport: `import { readFileSync } from "node:fs";

export const load = (file: string) => readFileSync(file, "utf-8");
`,
  preferSchemaTaggedError: `import { Data } from "effect";

export class NotFound extends Data.TaggedError("NotFound")<{
  readonly id: string;
}> {}
`,
  processEnvInEffect: `import { Effect } from "effect";

export const port = Effect.fn("Canary.port")(function* () {
  yield* Effect.void;
  return process.env["PORT"];
});
`,
  returnEffectInGen: `import { Effect } from "effect";

export const nested = Effect.fn("Canary.nested")(function* () {
  yield* Effect.void;
  return Effect.succeed(1);
});
`,
  runEffectInsideEffect: `import { Effect } from "effect";

export const nested = Effect.fn("Canary.nested")(function* () {
  yield* Effect.void;
  return Effect.runSync(Effect.succeed(1));
});
`,
  schemaSyncInEffect: `import { Effect, Schema } from "effect";

const Amount = Schema.Struct({ amount: Schema.Finite });

export const parse = Effect.fn("Canary.parse")(function* (input: unknown) {
  yield* Effect.void;
  return Schema.decodeUnknownSync(Amount)(input);
});
`,
  tryCatchInEffectGen: `import { Effect } from "effect";

export const parse = Effect.fn("Canary.parse")(function* (text: string) {
  yield* Effect.void;
  try {
    return BigInt(text);
  } catch {
    return 0n;
  }
});
`,
  unknownInEffectCatch: `import { Effect } from "effect";

export const load: Effect.Effect<number, unknown> = Effect.try({
  catch: (cause) => cause,
  try: () => 1,
});
`,
  unsafeEffectTypeAssertion: `import type { Effect } from "effect";

declare const program: Effect.Effect<string, "boom">;

export const narrowed = program as Effect.Effect<string>;
`,
} as const satisfies Readonly<Record<string, string>>;

export const warningPlants = {
  abortControllerInEffect: `import { Effect } from "effect";

export const signal = Effect.fn("Canary.signal")(function* () {
  yield* Effect.void;
  return new AbortController().signal;
});
`,
  catchDieToOrDie: `import { Effect } from "effect";

declare const readConfig: Effect.Effect<string, Error>;

export const program = readConfig.pipe(Effect.catch((error) => Effect.die(error)));
`,
  catchUnfailableEffect: `import { Effect } from "effect";

export const preview = Effect.succeed(1).pipe(
  Effect.catch(() => Effect.fail("never" as const))
);
`,
  errorPayloadShadowsName: `import { Schema } from "effect";

export class ToolNotFound extends Schema.TaggedError<ToolNotFound>()(
  "ToolNotFound",
  { name: Schema.String }
) {}
`,
  raceFirstWithSleepToTimeout: `import { Effect } from "effect";

declare const request: Effect.Effect<string, "failed">;

export const result = Effect.raceFirst(
  request,
  Effect.sleep("5 seconds").pipe(Effect.andThen(Effect.fail("late" as const)))
);
`,
  redundantMapError: `import { Effect, Schema } from "effect";

declare const first: Effect.Effect<number, "first">;
declare const second: Effect.Effect<string, "second">;

class RepoError extends Schema.TaggedError<RepoError>()("RepoError", {
  cause: Schema.String,
}) {}

export const program = Effect.gen(function* () {
  yield* first.pipe(Effect.mapError((cause) => new RepoError({ cause })));
  return yield* second.pipe(Effect.mapError((cause) => new RepoError({ cause })));
});
`,
  redundantOrDie: `import { Effect } from "effect";

declare const first: Effect.Effect<number, "first">;
declare const second: Effect.Effect<string, "second">;

export const program = Effect.gen(function* () {
  yield* first.pipe(Effect.orDie);
  return yield* second.pipe(Effect.orDie);
});
`,
  timeoutCatchTagToTimeoutOrElse: `import { Effect } from "effect";

declare const fetchQuote: Effect.Effect<string>;

export const quote = fetchQuote.pipe(
  Effect.timeout("5 seconds"),
  Effect.catchTag("TimeoutError", () => Effect.succeed("cached quote"))
);
`,
} as const satisfies Readonly<Record<string, string>>;
