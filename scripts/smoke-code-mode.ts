import { NodeRuntime } from "@effect/platform-node";
import { Clock, Effect, Option, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { forbiddenGuestGlobals } from "../packages/capability/src/sandbox-guest-globals.ts";

export const mcpVersion = "2026-07-28";

export class SmokeRefused extends Schema.TaggedError<
  SmokeRefused,
  { readonly brand: unique symbol }
>()("SmokeRefused", {
  failures: Schema.Array(Schema.String),
  origin: Schema.optionalKey(Schema.String),
}) {
  override get message() {
    return this.origin === undefined
      ? "Cannot run the hosted smoke check. The program needs a deployed HTTPS origin, not a local Worker. Fix: run `node scripts/smoke-code-mode.ts https://<website-host> [query]`."
      : `Code mode on ${this.origin} failed its hosted smoke check. The deployed Website did not return the required evidence. Fix: inspect the failing check and the \`CODE_SANDBOX\` binding.`;
  }
}

export interface Outcome {
  readonly status: number;
  readonly elapsedMs: number;
  readonly failed: boolean;
  readonly text: string;
}

const ToolCallResponse = Schema.Struct({
  id: Schema.Literal(1),
  result: Schema.Struct({
    content: Schema.Array(Schema.Struct({ text: Schema.String })),
    isError: Schema.optional(Schema.Boolean),
  }),
});

const Run = Schema.Struct({
  result: Schema.Unknown,
  toolCalls: Schema.Array(Schema.String),
});

const decodePage = Schema.is(
  Schema.Struct({ id: Schema.String, title: Schema.String })
);

const blockedFetch = Schema.is(
  Schema.Struct({ fetched: Schema.Literal(false) })
);

const decodeRun = Schema.decodeOption(Schema.fromJsonString(Run));

export interface SmokeCheck {
  readonly budget: `${number} seconds`;
  readonly code: string;
  readonly judge: (outcome: Outcome) => boolean;
  readonly name: string;
}

const succeeded = (
  outcome: Outcome,
  check: (run: typeof Run.Type) => boolean
) =>
  outcome.status === 200 &&
  !outcome.failed &&
  Option.exists(decodeRun(outcome.text), check);

const refused = (outcome: Outcome, reason: string) =>
  outcome.status === 200 && outcome.failed && outcome.text === reason;

export const smokeChecks = (query = "a"): readonly SmokeCheck[] => [
  {
    budget: "15 seconds",
    code: `
const found = await tools.search({ query: ${JSON.stringify(query)} });
const page = await tools.read({ id: found.matches[0].id });
return { id: page.id, title: page.title };`,
    judge: (outcome) =>
      succeeded(
        outcome,
        (run) =>
          decodePage(run.result) &&
          run.toolCalls.length === 2 &&
          run.toolCalls[0] === "search" &&
          run.toolCalls[1] === "read"
      ),
    name: "search then read returns a page id and title",
  },
  {
    budget: "20 seconds",
    code: "while (true) {}",
    judge: (outcome) =>
      refused(outcome, "The program exceeded its execution timeout"),
    name: "the host reports the execution timeout",
  },
  {
    budget: "15 seconds",
    code: `
try {
  await fetch("https://example.com/");
  return { fetched: true };
} catch {
  return { fetched: false };
}`,
    judge: (outcome) => succeeded(outcome, (run) => blockedFetch(run.result)),
    name: "fetch is refused inside the program",
  },
  {
    budget: "15 seconds",
    code: `return ${JSON.stringify(forbiddenGuestGlobals)}.filter((name) => name in globalThis || typeof globalThis[name] !== "undefined");`,
    judge: (outcome) =>
      succeeded(outcome, (run) => Schema.is(Schema.Tuple([]))(run.result)),
    name: "no forbidden globals are visible",
  },
  {
    budget: "15 seconds",
    code: 'import "fixture";',
    judge: (outcome) =>
      refused(
        outcome,
        "The program has invalid JavaScript syntax. Only an async function body is accepted. Fix: remove module statements and return a value from the body."
      ),
    name: "the parser refuses static imports",
  },
  {
    budget: "15 seconds",
    code: 'return import("fixture");',
    judge: (outcome) =>
      refused(
        outcome,
        "The program requests module access. Guest programs cannot import modules. Fix: call the supplied tools instead."
      ),
    name: "the parser refuses dynamic imports",
  },
];

const invalidOrigin = () => new SmokeRefused({ failures: [] });

export const parseOrigin = Effect.fn("SmokeCodeMode.parseOrigin")(
  function* parseOrigin(given: string | undefined) {
    const url = yield* Effect.try({
      try: () => new URL(given ?? ""),
      catch: invalidOrigin,
    });

    if (
      url.protocol !== "https:" ||
      /(?:^|\.)localhost\.?$|^127\.|^\[::1\]$/iu.test(url.hostname)
    ) {
      return yield* invalidOrigin();
    }

    return url.origin;
  }
);

const decodeReply = Schema.decodeOption(
  Schema.fromJsonString(ToolCallResponse)
);

export const replyOf = (body: string, contentType: string) => {
  if (!contentType.startsWith("text/event-stream")) {
    return decodeReply(body);
  }

  for (const frame of body.split(/\r?\n\r?\n/u)) {
    const data = frame
      .split(/\r?\n/u)
      .flatMap((line) =>
        line.startsWith("data:") ? [line.slice(5).trimStart()] : []
      )
      .join("\n");

    const reply = decodeReply(data);

    if (Option.isSome(reply)) {
      return reply;
    }
  }

  return Option.none();
};

const callExecute = Effect.fn("SmokeCodeMode.execute")(function* callExecute(
  origin: string,
  code: string
) {
  const client = yield* HttpClient.HttpClient;
  const started = yield* Clock.currentTimeMillis;

  const response = yield* client.execute(
    HttpClientRequest.post(`${origin}/mcp`).pipe(
      HttpClientRequest.setHeaders({
        accept: "application/json, text/event-stream",
        "mcp-method": "tools/call",
        "mcp-name": "execute",
        "mcp-protocol-version": mcpVersion,
      }),
      HttpClientRequest.bodyText(
        JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method: "tools/call",
          params: {
            _meta: {
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/protocolVersion": mcpVersion,
            },
            arguments: { code },
            name: "execute",
          },
        }),
        "application/json"
      )
    )
  );

  const body = yield* response.text;
  const elapsedMs = (yield* Clock.currentTimeMillis) - started;

  const reply = replyOf(body, response.headers["content-type"] ?? "");

  if (response.status !== 200 || Option.isNone(reply)) {
    return yield* new SmokeRefused({
      failures: [`Invalid MCP reply (HTTP ${String(response.status)})`],
      origin,
    });
  }

  const { result } = reply.value;

  return {
    status: response.status,
    elapsedMs,
    failed: result.isError === true,
    text: result.content[0]?.text ?? "",
  } satisfies Outcome;
});

export const smokeCodeMode = Effect.fn("SmokeCodeMode.run")(
  function* smokeCodeMode(given: string | undefined, query?: string) {
    const origin = yield* parseOrigin(given);
    const failures: string[] = [];

    for (const check of smokeChecks(query)) {
      const verdict = yield* callExecute(origin, check.code).pipe(
        Effect.timeout(check.budget),
        Effect.map((outcome) => ({
          elapsedMs: outcome.elapsedMs,
          problem: check.judge(outcome)
            ? Option.none()
            : Option.some("unexpected MCP result"),
        })),
        Effect.catch((error) =>
          Effect.succeed({
            elapsedMs: -1,
            problem: Option.some(
              `the request failed or ran past ${check.budget}: ${String(error)}`
            ),
          })
        )
      );

      const timing =
        verdict.elapsedMs < 0 ? "" : ` (${String(verdict.elapsedMs)} ms)`;

      yield* Option.match(verdict.problem, {
        onNone: () => Effect.log(`ok   ${check.name}${timing}`),
        onSome: (problem) => {
          failures.push(`${check.name}: ${problem}`);

          return Effect.logError(`FAIL ${check.name}${timing}: ${problem}`);
        },
      });
    }

    if (failures.length > 0) {
      return yield* new SmokeRefused({ failures, origin });
    }

    return origin;
  }
);

if (import.meta.main) {
  NodeRuntime.runMain(
    smokeCodeMode(process.argv[2], process.argv[3]).pipe(
      Effect.provide(FetchHttpClient.layer)
    )
  );
}
