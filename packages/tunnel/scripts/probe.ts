// @effect-diagnostics-next-line nodeBuiltinImport:off -- HttpClient normalizes request paths, and this probe must send each path byte-exact.
import { request } from "node:https";

import { Console, Effect, Option, Schema } from "effect";

import { ProbeRequestFailed } from "./probe-request-failed.ts";

const usage =
  "node packages/tunnel/scripts/probe.ts https://app.example.com [--health] [--pair-path /v1]";

class InvalidProbeArguments extends Schema.TaggedError<
  InvalidProbeArguments,
  { readonly brand: unique symbol }
>()("InvalidProbeArguments", { argumentCount: Schema.Int }) {
  override get message() {
    return `Invalid probe arguments (${this.argumentCount} supplied). This smoke test needs one bare HTTPS origin. Fix: run \`${usage}\`.`;
  }
}

export interface ProbeCase {
  readonly method: string;
  readonly path: string;
  readonly status: number;
}

const refusedPairPaths = (prefix: string) => [
  `${prefix}/pair`,
  `${prefix}/pair/x`,
  `/${prefix}/pair`,
  `${prefix}/%70air`,
  `${prefix}//pair`,
  `${prefix}/pair?x`,
];

export const probeCases = ({
  health,
  pairPrefix,
}: {
  readonly health: boolean;
  readonly pairPrefix: string | undefined;
}): ProbeCase[] => [
  { method: "GET", path: "/", status: 404 },
  ...(pairPrefix === undefined
    ? []
    : [
        { method: "GET", path: pairPrefix, status: 404 },
        ...refusedPairPaths(pairPrefix).flatMap((path) => [
          { method: "GET", path, status: 404 },
          { method: "POST", path, status: 404 },
        ]),
      ]),
  ...(health
    ? [
        { method: "GET", path: "/health", status: 200 },
        ...["HEAD", "POST", "PUT", "DELETE"].map((method) => ({
          method,
          path: "/health",
          status: 404,
        })),
        ...[
          "/healthz",
          "/health/x",
          "/health/../v1/pair",
          "/health%2f..%2fv1%2fpair",
        ].map((path) => ({ method: "GET", path, status: 404 })),
      ]
    : []),
];

export const requestTarget = (origin: URL, path: string) => ({
  hostname: origin.hostname,
  port: origin.port === "" ? 443 : Number(origin.port),
  path,
});

interface ProbeReading {
  readonly actual: number;
  readonly expected: number;
  readonly cacheControl: string | undefined;
  readonly cacheStatus: string | undefined;
}

export const classifyProbe = ({
  actual,
  expected,
  cacheControl,
  cacheStatus,
}: ProbeReading) => {
  const status = cacheStatus?.trim().toUpperCase();

  const edgeCache =
    status === "DYNAMIC" || status === "BYPASS" || status === "HIT"
      ? status
      : "unconfirmed";

  const directives = new Set(
    cacheControl?.split(",").map((part) => part.trim().toLowerCase())
  );

  const privateNoStore =
    directives.has("private") && directives.has("no-store");

  const bypassed = edgeCache === "DYNAMIC" || edgeCache === "BYPASS";

  if (
    actual !== expected ||
    edgeCache === "HIT" ||
    (expected === 404 ? !bypassed : !privateNoStore)
  ) {
    return { edgeCache, outcome: "FAIL", privateNoStore } as const;
  }

  return {
    edgeCache,
    outcome: privateNoStore ? "PASS" : "WARN",
    privateNoStore,
  } as const;
};

interface RawResponse {
  readonly status: number;
  readonly cacheControl: string | undefined;
  readonly cacheStatus: string | undefined;
}

const header = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value.join(", ") : value;

const send = (origin: URL, { method, path }: ProbeCase) =>
  Effect.callback<RawResponse, ProbeRequestFailed>((resume, signal) => {
    const outgoing = request(
      { ...requestTarget(origin, path), method, signal, timeout: 15_000 },
      (incoming) => {
        incoming.resume();
        incoming.on("end", () => {
          resume(
            Effect.succeed({
              status: incoming.statusCode ?? 0,
              cacheControl: header(incoming.headers["cache-control"]),
              cacheStatus: header(incoming.headers["cf-cache-status"]),
            })
          );
        });
      }
    );

    outgoing.on("timeout", () => {
      outgoing.destroy();
    });
    outgoing.on("error", () => {
      resume(Effect.fail(new ProbeRequestFailed({ method, path })));
    });
    outgoing.end();
  });

const probe = Effect.fn("TunnelProbe.request")(function* probe(
  origin: URL,
  item: ProbeCase
) {
  const response = yield* send(origin, item).pipe(Effect.option);

  if (Option.isNone(response)) {
    yield* Console.log(`FAIL ${item.method} ${item.path}: no HTTP response`);

    return false;
  }

  const { status: actual, cacheControl, cacheStatus } = response.value;

  const { edgeCache, outcome, privateNoStore } = classifyProbe({
    actual,
    expected: item.status,
    cacheControl,
    cacheStatus,
  });

  yield* Console.log(
    `${outcome} ${item.method} ${item.path}: HTTP ${actual} (expected ${item.status}), CF-Cache-Status ${edgeCache}, private/no-store ${privateNoStore ? "present" : "missing"}`
  );

  return outcome !== "FAIL";
});

export const parseProbeArgs = (args: readonly string[]) => {
  const [hostname, ...flags] = args;
  const origin = hostname === undefined ? null : URL.parse(hostname);
  let health = false;
  let pairPrefix: string | undefined;

  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index];

    if (flag === "--health" && !health) {
      health = true;
    } else if (
      flag === "--pair-path" &&
      pairPrefix === undefined &&
      /^(?:\/(?!\.+(?:\/|$))[A-Za-z0-9._~-]+)+$/u.test(flags[index + 1] ?? "")
    ) {
      pairPrefix = flags[index + 1];
      index += 1;
    } else {
      return null;
    }
  }

  return origin && origin.protocol === "https:" && origin.origin === hostname
    ? { origin, health, pairPrefix }
    : null;
};

const main = Effect.fn("TunnelProbe.run")(function* main(args: string[]) {
  if (args.length === 1 && args[0] === "--help") {
    yield* Console.log(`Usage: ${usage}`);

    return 0;
  }

  const parsed = parseProbeArgs(args);

  if (parsed === null) {
    return yield* new InvalidProbeArguments({ argumentCount: args.length });
  }

  const results = yield* Effect.forEach(probeCases(parsed), (item) =>
    probe(parsed.origin, item)
  );

  return results.every(Boolean) ? 0 : 1;
});

if (import.meta.main) {
  process.exitCode = await Effect.runPromise(
    main(process.argv.slice(2)).pipe(
      Effect.catchTag("InvalidProbeArguments", (error) =>
        Console.error(error.message).pipe(Effect.as(2))
      )
    )
  );
}
