import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  Clock,
  Effect,
  FileSystem,
  Option,
  Path,
  Result,
  Schema,
  Stream,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { probeMessages, sameOrigin } from "./webmcp-probe-messages.ts";

class ProbeFailed extends Schema.TaggedError<
  ProbeFailed,
  { readonly brand: unique symbol }
>()("ProbeFailed", { message: Schema.String }) {}

const origin = process.env.WEBMCP_PROBE_ORIGIN ?? "https://ratstack.sh";

const minimumTokenDays = 14;

const commandSeconds = 45;

type ProtocolParams = Readonly<Record<string, Schema.Json>>;

interface PageExpectation {
  readonly path: string;
  readonly tools: readonly string[];
  readonly search?: string;
}

const pages: readonly PageExpectation[] = [
  { path: "/", tools: ["search", "read", "learnDeck"] },
  {
    path: "/lore/one-capability-every-surface",
    tools: ["page.read", "page.backlinks", "page.neighbors", "page.mentions"],
  },
  { path: "/systems/learn", tools: ["page.read", "page.learnCard"] },
  { path: "/skills/learn", tools: ["page.learnCard"] },
  { path: "/search", search: "capability", tools: ["search", "read"] },
  {
    path: "/tube/production-grade-typescript-by-johannes-schickling",
    tools: ["page.video", "page.seek"],
  },
];

const Token = Schema.Struct({
  expiry: Schema.Int,
  feature: Schema.String,
  origin: Schema.String,
});

const decodeToken = Schema.decodeUnknownOption(Schema.fromJsonString(Token));

const decodeBase64 = Option.liftThrowable(atob);

const tokenPayload = (signed: string) =>
  Option.flatMap(decodeBase64(signed), (binary) =>
    decodeToken(
      new TextDecoder().decode(
        Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0).slice(69)
      )
    )
  );

const fetchText = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
    Effect.mapError(
      (cause) =>
        new ProbeFailed({
          message: probeMessages.fetchFailed(url, cause.message),
        })
    )
  );

const checkToken = Effect.gen(function* checkToken() {
  const script = yield* fetchText(`${origin}/assets/webmcp-origin-trial.js`);

  const signed = /content\s*=\s*"(?<token>[A-Za-z0-9+/=]+)"/u.exec(script)
    ?.groups?.token;

  const payload = Option.flatMap(Option.fromNullishOr(signed), tokenPayload);

  if (Option.isNone(payload) || payload.value.feature !== "WebMCP") {
    return yield* new ProbeFailed({ message: probeMessages.noToken });
  }

  if (!sameOrigin(payload.value.origin, origin)) {
    return yield* new ProbeFailed({
      message: probeMessages.wrongOrigin(payload.value.origin, origin),
    });
  }

  const now = yield* Clock.currentTimeMillis;
  const days = Math.floor((payload.value.expiry * 1000 - now) / 86_400_000);

  if (days < minimumTokenDays) {
    return yield* new ProbeFailed({
      message: probeMessages.tokenExpiring(days),
    });
  }

  return days;
});

const Response = Schema.Struct({
  id: Schema.optional(Schema.Int),
  method: Schema.optional(Schema.String),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
});

const decodeResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(Response)
);

const Evaluation = Schema.Struct({
  result: Schema.Struct({
    value: Schema.Struct({
      api: Schema.Boolean,
      names: Schema.Array(Schema.String),
      form: Schema.optional(Schema.Boolean),
      declarative: Schema.optional(Schema.Boolean),
      matches: Schema.optional(Schema.Int),
    }),
  }),
});

const decodeEvaluation = Schema.decodeUnknownOption(Evaluation);

const openSocket = (socketUrl: string) =>
  Effect.callback<WebSocket, ProbeFailed>((resume) => {
    const socket = new WebSocket(socketUrl);

    const onOpen = () => {
      socket.removeEventListener("error", onError);
      resume(Effect.succeed(socket));
    };

    const onError = () => {
      resume(
        Effect.fail(
          new ProbeFailed({ message: probeMessages.socketRefused(socketUrl) })
        )
      );
    };

    socket.addEventListener("open", onOpen, { once: true });
    socket.addEventListener("error", onError, { once: true });

    return Effect.sync(() => {
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("error", onError);
      socket.close();
    });
  });

const command = (
  socket: WebSocket,
  id: number,
  method: string,
  params: ProtocolParams,
  settledBy: string | undefined
) =>
  Effect.callback<unknown, ProbeFailed>((resume) => {
    let replied = Option.none<unknown>();
    let settled = settledBy === undefined;

    const finish = (outcome: Effect.Effect<unknown, ProbeFailed>) => {
      detach();
      resume(outcome);
    };

    const onMessage = (event: MessageEvent) => {
      const reply = decodeResponse(String(event.data));

      if (Option.isNone(reply)) {
        return;
      }

      if (reply.value.error !== undefined && reply.value.id === id) {
        finish(
          Effect.fail(
            new ProbeFailed({
              message: probeMessages.commandFailed(
                method,
                reply.value.error.message
              ),
            })
          )
        );

        return;
      }

      if (reply.value.id === id) {
        replied = Option.some(reply.value.result);
      }

      if (
        reply.value.method !== undefined &&
        reply.value.method === settledBy
      ) {
        settled = true;
      }

      if (settled && Option.isSome(replied)) {
        finish(Effect.succeed(replied.value));
      }
    };

    const onClose = () => {
      finish(
        Effect.fail(
          new ProbeFailed({ message: probeMessages.socketClosed(method) })
        )
      );
    };

    const detach = () => {
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("close", onClose);
      socket.removeEventListener("error", onClose);
    };

    socket.addEventListener("message", onMessage);
    socket.addEventListener("close", onClose);
    socket.addEventListener("error", onClose);
    socket.send(JSON.stringify({ id, method, params }));

    return Effect.sync(detach);
  }).pipe(
    Effect.timeoutOrElse({
      duration: `${commandSeconds} seconds`,
      orElse: () =>
        Effect.fail(
          new ProbeFailed({
            message: probeMessages.commandTimedOut(method, commandSeconds),
          })
        ),
    })
  );

const devtools = (socketUrl: string) =>
  Effect.acquireRelease(openSocket(socketUrl), (socket) =>
    Effect.sync(() => {
      socket.close();
    })
  ).pipe(
    Effect.map((socket) => {
      let next = 0;

      return (
        method: string,
        params: ProtocolParams = {},
        settledBy?: string
      ) =>
        Effect.suspend(() => {
          if (socket.readyState !== WebSocket.OPEN) {
            return Effect.fail(
              new ProbeFailed({ message: probeMessages.socketClosed(method) })
            );
          }

          next += 1;

          return command(socket, next, method, params, settledBy);
        });
    })
  );

const pageScript = (
  expectation: PageExpectation
) => `(async (expected, query) => {
  const context = document.modelContext ?? navigator.modelContext;
  if (context === undefined) return { api: false, names: [] };
  const listed = async () => (await context.getTools()).map((tool) => tool.name);
  const until = Date.now() + 20000;
  let names = await listed();
  while (!expected.every((name) => names.includes(name)) && Date.now() < until) {
    await new Promise((settle) => {
      context.addEventListener?.("toolchange", settle, { once: true });
      setTimeout(settle, 500);
    });
    names = await listed();
  }
  if (query === null) return { api: true, names };
  const form = document.querySelector('form[toolname="search"]') !== null;
  const search = (await context.getTools()).find((tool) => tool.name === "search");
  if (search === undefined) return { api: true, declarative: false, form, matches: 0, names };
  let declarative = false;
  const onSubmit = (event) => {
    if (event.target?.getAttribute?.("toolname") === "search" && event.agentInvoked === true) declarative = true;
  };
  window.addEventListener("submit", onSubmit, { capture: true });
  const raw = await context.executeTool(search, { query });
  window.removeEventListener("submit", onSubmit, { capture: true });
  const result = typeof raw === "string" ? JSON.parse(raw) : raw;
  const matches = Array.isArray(result?.matches) ? result.matches.length : 0;
  return { api: true, declarative, form, matches, names };
})(${JSON.stringify(expectation.tools)}, ${JSON.stringify(expectation.search ?? null)})`;

const searchFailure = (
  url: string,
  query: string,
  { declarative, form, matches }: typeof Evaluation.Type.result.value
) => {
  if (form !== true) {
    return Option.some(probeMessages.noForm(url));
  }

  if (declarative !== true) {
    return Option.some(probeMessages.notDeclarative(url));
  }

  return (matches ?? 0) === 0
    ? Option.some(probeMessages.noMatches(url, query))
    : Option.none();
};

const probePage = (
  send: (
    method: string,
    params?: ProtocolParams,
    settledBy?: string
  ) => Effect.Effect<unknown, ProbeFailed>,
  expectation: PageExpectation
) =>
  Effect.gen(function* probeOnePage() {
    const url = `${origin}${expectation.path}`;
    yield* send("Page.navigate", { url }, "Page.loadEventFired");

    const evaluated = yield* send("Runtime.evaluate", {
      awaitPromise: true,
      expression: pageScript(expectation),
      returnByValue: true,
    });

    const outcome = decodeEvaluation(evaluated);

    if (Option.isNone(outcome)) {
      return yield* new ProbeFailed({
        message: probeMessages.pageThrew(url, JSON.stringify(evaluated)),
      });
    }

    const { value } = outcome.value.result;

    if (!value.api) {
      return yield* new ProbeFailed({ message: probeMessages.noApi(url) });
    }

    const missing = expectation.tools.filter(
      (name) => !value.names.includes(name)
    );

    if (missing.length > 0) {
      return yield* new ProbeFailed({
        message: probeMessages.missingTools(url, value.names.length, missing),
      });
    }

    const failed =
      expectation.search === undefined
        ? Option.none()
        : searchFailure(url, expectation.search, value);

    if (Option.isSome(failed)) {
      return yield* new ProbeFailed({ message: failed.value });
    }

    process.stdout.write(
      `${JSON.stringify({ declarative: value.declarative, matches: value.matches, path: expectation.path, tools: value.names.length })}\n`
    );

    return value.names.length;
  });

const pageTarget = (port: string) =>
  fetchText(`http://127.0.0.1:${port}/json/list`).pipe(
    Effect.map((text) =>
      Schema.decodeUnknownOption(
        Schema.fromJsonString(
          Schema.Array(
            Schema.Struct({
              type: Schema.String,
              webSocketDebuggerUrl: Schema.String,
            })
          )
        )
      )(text).pipe(
        Option.flatMap((list) =>
          Option.fromNullishOr(list.find(({ type }) => type === "page"))
        )
      )
    ),
    Effect.flatMap(
      Effect.fromOption(
        () => new ProbeFailed({ message: probeMessages.noPageTarget })
      )
    )
  );

const probe = Effect.gen(function* probe() {
  const [chrome] = process.argv.slice(2);

  if (chrome === undefined || chrome.trim() === "") {
    return yield* new ProbeFailed({ message: probeMessages.noChrome });
  }

  const days = yield* checkToken;
  process.stdout.write(`${JSON.stringify({ tokenDaysLeft: days })}\n`);

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const profile = yield* fs.makeTempDirectoryScoped({
    prefix: "webmcp-probe-",
  });

  const child = yield* spawner.spawn(
    ChildProcess.make(
      chrome,
      [
        "--headless=new",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${path.resolve(profile)}`,
        "--remote-debugging-port=0",
        "about:blank",
      ],
      { stdin: "ignore" }
    )
  );

  const browserSocket = yield* child.stderr.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filterMap((line) => {
      const socket = /DevTools listening on (?<socket>ws:\S+)/u.exec(line)
        ?.groups?.socket;

      return socket === undefined ? Result.fail(line) : Result.succeed(socket);
    }),
    Stream.runHead,
    Effect.flatMap(
      Effect.fromOption(
        () => new ProbeFailed({ message: probeMessages.chromeExited(chrome) })
      )
    )
  );

  const target = yield* pageTarget(new URL(browserSocket).port);

  const send = yield* devtools(target.webSocketDebuggerUrl);
  yield* send("Page.enable");
  const version = yield* send("Browser.getVersion");
  process.stdout.write(`${JSON.stringify({ chrome: version })}\n`);

  const outcomes = yield* Effect.all(
    pages.map((expectation) => probePage(send, expectation).pipe(Effect.result))
  );

  const failures = outcomes.flatMap((outcome) =>
    Result.isFailure(outcome) ? [outcome.failure.message] : []
  );

  if (failures.length > 0) {
    return yield* new ProbeFailed({ message: failures.join("\n") });
  }

  return outcomes.length;
}).pipe(
  Effect.scoped,
  Effect.provide([NodeServices.layer, FetchHttpClient.layer])
);

NodeRuntime.runMain(probe);
