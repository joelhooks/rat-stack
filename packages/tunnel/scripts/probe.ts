import { Console, Effect, Option, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

class InvalidProbeArguments extends Schema.TaggedError<
  InvalidProbeArguments,
  { readonly brand: unique symbol }
>()("InvalidProbeArguments", { argumentCount: Schema.Int }) {
  override get message() {
    return `Invalid probe arguments (${this.argumentCount} supplied). This smoke test needs one bare HTTPS origin. Fix: run \`node packages/tunnel/scripts/probe.ts https://app.example.com [--health]\`.`;
  }
}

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

const probe = Effect.fn("TunnelProbe.get")(function* probe({
  origin,
  path,
  status,
}: {
  origin: URL;
  path: string;
  status: number;
}) {
  const response = yield* HttpClient.get(new URL(path, origin)).pipe(
    Effect.option
  );

  if (Option.isNone(response)) {
    yield* Console.log(`FAIL GET ${path}: no HTTP response`);

    return false;
  }

  const { status: actual, headers } = response.value;

  const { edgeCache, outcome, privateNoStore } = classifyProbe({
    actual,
    expected: status,
    cacheControl: headers["cache-control"],
    cacheStatus: headers["cf-cache-status"],
  });

  yield* Console.log(
    `${outcome} GET ${path}: HTTP ${actual} (expected ${status}), CF-Cache-Status ${edgeCache}, private/no-store ${privateNoStore ? "present" : "missing"}`
  );

  return outcome !== "FAIL";
});

const main = Effect.fn("TunnelProbe.run")(function* main(args: string[]) {
  const [hostname, health, ...rest] = args;
  const origin = hostname === undefined ? null : URL.parse(hostname);

  if (
    !origin ||
    origin.protocol !== "https:" ||
    origin.origin !== hostname ||
    rest.length !== 0 ||
    (health !== undefined && health !== "--health")
  ) {
    return yield* new InvalidProbeArguments({ argumentCount: args.length });
  }

  const cases = [
    { path: "/", status: 404 },
    { path: "/v1", status: 404 },
    ...(health === "--health" ? [{ path: "/health", status: 200 }] : []),
  ];

  const results = yield* Effect.forEach(
    ({ path, status }: { path: string; status: number }) =>
      probe({ origin, path, status })
  )(cases);

  return results.every(Boolean) ? 0 : 1;
});

if (import.meta.main) {
  process.exitCode = await Effect.runPromise(
    main(process.argv.slice(2)).pipe(
      Effect.catchTag("InvalidProbeArguments", (error) =>
        Console.error(error.message).pipe(Effect.as(2))
      ),
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "manual",
      }),
      Effect.provide(FetchHttpClient.layer)
    )
  );
}
