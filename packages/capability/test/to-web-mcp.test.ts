import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { defineContract } from "../src/contract.js";
import { pageTool, toWebMcp } from "../src/to-web-mcp.js";
import type { WebMcpContext, WebMcpTool } from "../src/to-web-mcp.js";

class NoReading extends Schema.TaggedError<
  NoReading,
  { readonly brand: unique symbol }
>()("NoReading", {
  cause: Schema.Unknown,
  reason: Schema.String,
}) {}

const readingContract = defineContract("reading", {
  annotations: { openWorld: true, readOnly: true, title: "Read a channel" },
  description: "Read the channel at the given offset.",
  failure: NoReading,
  input: Schema.Struct({ offset: Schema.FiniteFromString }),
  output: Schema.Struct({ value: Schema.FiniteFromString }),
});

const hopsContract = defineContract("hops", {
  annotations: { idempotent: true, readOnly: true },
  description: "List pages near one page.",
  failure: Schema.Never,
  input: Schema.Struct({
    depth: Schema.Literals([1, 2]),
    slug: Schema.String,
  }),
  output: Schema.Struct({ depth: Schema.Finite, slug: Schema.String }),
});

const modelContext = () => {
  const tools: WebMcpTool[] = [];

  const context: WebMcpContext = {
    registerTool(tool, { signal }) {
      tools.push(tool);
      signal.addEventListener(
        "abort",
        () => {
          tools.length = 0;
        },
        { once: true }
      );

      return Promise.resolve();
    },
  };

  return { context, tools };
};

it.effect.prop(
  "decodes and encodes through the shared contract for each offset",
  { offset: Schema.Int },
  ({ offset }) =>
    Effect.gen(function* webMcpCodecRoundTrip() {
      const { context, tools } = modelContext();
      const signal = yield* Effect.abortSignal;
      yield* toWebMcp([readingContract]).register(
        context,
        {
          reading: ({ offset: decoded }) =>
            Effect.succeed({ value: decoded + 1 }),
        },
        { signal }
      );

      const tool = yield* Effect.fromNullishOr(tools[0]);
      expect(tool.title).toBe("Read a channel");
      expect(tool.annotations).toEqual({
        consequentialHint: false,
        readOnlyHint: true,
        untrustedContentHint: true,
      });

      const result = yield* Effect.promise(() =>
        tool.execute({ offset: String(offset) })
      );

      expect(result).toEqual({ value: String(offset + 1) });
    })
);

it.effect.prop(
  "a page tool advertises only unbound fields and the page's binding wins over agent input",
  {
    depth: Schema.Literals([1, 2]),
    page: Schema.String,
    supplied: Schema.String,
  },
  ({ depth, page, supplied }) =>
    Effect.gen(function* pageBindingWins() {
      const { context, tools } = modelContext();
      const signal = yield* Effect.abortSignal;
      yield* toWebMcp([hopsContract]).registerPage(
        context,
        { hops: (input) => Effect.succeed(input) },
        [
          pageTool(hopsContract, {
            bound: { slug: page },
            description: "Pages near this one.",
            name: "page.hops",
          }),
        ],
        { signal }
      );

      const tool = yield* Effect.fromNullishOr(tools[0]);
      expect(tool.name).toBe("page.hops");
      expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual(["depth"]);

      const result = yield* Effect.promise(() =>
        tool.execute({ depth, slug: supplied })
      );

      expect(result).toEqual({ depth, slug: page });
    })
);

const AgentInput = Schema.Union([
  Schema.Null,
  Schema.Undefined,
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Array(Schema.String),
]);

it.effect.prop(
  "a fully bound page tool treats a missing input as empty and rejects any other non-object",
  { input: AgentInput },
  ({ input }) =>
    Effect.gen(function* boundToolInputs() {
      const { context, tools } = modelContext();
      const signal = yield* Effect.abortSignal;
      const called: string[] = [];

      yield* toWebMcp([hopsContract]).registerPage(
        context,
        {
          hops: (decoded) =>
            Effect.sync(() => {
              called.push(decoded.slug);

              return decoded;
            }),
        },
        [
          pageTool(hopsContract, {
            bound: { depth: 1, slug: "here" },
            description: "Pages near this one.",
            name: "page.hops",
          }),
        ],
        { signal }
      );

      const tool = yield* Effect.fromNullishOr(tools[0]);

      const outcome = yield* Effect.promise(() =>
        tool
          .execute(input)
          .then(() => true)
          .catch(() => false)
      );

      const nullish = input === null || input === undefined;
      expect(outcome).toBe(nullish);
      expect(called).toEqual(nullish ? ["here"] : []);
    })
);

it.effect(
  "skips contracts a declarative form owns and refuses names the draft API rejects",
  () =>
    Effect.gen(function* declaredAndInvalidNames() {
      const { context, tools } = modelContext();
      const signal = yield* Effect.abortSignal;
      const projection = toWebMcp([readingContract, hopsContract]);

      const invokers = {
        hops: () => Effect.succeed({ depth: 1, slug: "a" }),
        reading: () => Effect.succeed({ value: 1 }),
      };

      yield* projection.register(context, invokers, {
        declared: new Set(["reading"]),
        signal,
      });
      expect(tools.map(({ name }) => name)).toEqual(["hops"]);

      const refused = yield* projection
        .registerPage(
          context,
          invokers,
          [
            pageTool(hopsContract, {
              bound: { slug: "a" },
              description: "Pages near this one.",
              name: "page hops",
            }),
          ],
          { signal }
        )
        .pipe(Effect.exit);

      expect(refused._tag).toBe("Failure");
      expect(tools.map(({ name }) => name)).toEqual(["hops"]);

      const answered = yield* projection.answer(
        invokers,
        "reading",
        { offset: "3" },
        signal
      );

      expect(answered).toEqual({ value: "1" });
    })
);

it.effect(
  "rejects invalid input without dispatch, exposes only typed failure text, and unregisters on abort",
  () =>
    Effect.gen(function* webMcpFailureAndAbort() {
      const { context, tools } = modelContext();
      // @effect-diagnostics-next-line abortControllerInEffect:off -- the test plays the browser page, which aborts the WebMCP registration by hand
      const controller = new AbortController();
      const invoked: number[] = [];
      yield* toWebMcp([readingContract]).register(
        context,
        {
          reading: ({ offset }) =>
            Effect.sync(() => invoked.push(offset)).pipe(
              Effect.andThen(
                Effect.fail(
                  new NoReading({
                    cause: "private detail",
                    reason: "No such channel.",
                  })
                )
              )
            ),
        },
        { signal: controller.signal }
      );

      const tool = yield* Effect.fromNullishOr(tools[0]);
      yield* Effect.promise(() =>
        expect(tool.execute({ offset: "not a number" })).rejects.toThrow()
      );
      expect(invoked).toEqual([]);
      yield* Effect.promise(() =>
        expect(tool.execute({ offset: "7" })).rejects.toThrow(
          /^No such channel\.$/u
        )
      );
      expect(invoked).toEqual([7]);
      controller.abort();
      expect(tools).toEqual([]);
    })
);
