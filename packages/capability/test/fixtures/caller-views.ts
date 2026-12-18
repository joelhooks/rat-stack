import { Effect, FileSystem, Layer, Path, Schema } from "effect";
import { Etag, HttpPlatform, HttpRouter } from "effect/http";

import {
  callerCodeMode,
  callerHttpSurface,
  toCallerMcp,
} from "../../src/caller-surfaces.js";
import type { AuthenticateCaller } from "../../src/caller-surfaces.js";
import {
  AuthorizationDenied,
  cartridge,
  composeCartridges,
  defineContract,
  implement,
} from "../../src/index.js";
import type { AuthorizationRequest, PlainSchema } from "../../src/index.js";
import { serverLayer } from "../mcp-harness.js";

export const alice = { authorization: "Synthetic alpha" };

export const bob = { authorization: "Synthetic beta" };

export const witness = { tenant: "tenant-one", product: "catalog" };

const Input = Schema.Struct({ tenant: Schema.String, product: Schema.String });

const decodeInput = Schema.is(Input);

type Grant = "main" | "aux" | "join" | "source" | "unproven" | "retired";

class SourceRefused extends Schema.TaggedError<
  SourceRefused,
  { readonly brand: unique symbol }
>()("SourceRefused", { cause: Schema.Defect() }) {}

const contract = <const K extends string, const F extends PlainSchema>(
  name: K,
  action: Grant,
  failure: F
) =>
  defineContract(name, {
    annotations: { readOnly: true },
    authorization: { action, policyClass: "invoke" },
    description: "Read a synthetic record",
    failure,
    input: Input,
    output: Schema.String,
  });

const fixtures = (starts: string[], onEnter: (action: string) => void) => {
  const begin = (action: string) =>
    Effect.sync(() => {
      starts.push(action);
      onEnter(action);

      return action;
    });

  const source = implement(
    contract("owner_source", "source", Schema.Never),
    () => begin("source")
  );

  const main = implement(contract("owner_main", "main", Schema.Never), () =>
    begin("main")
  );

  const aux = implement(contract("owner_aux", "aux", Schema.Never), () =>
    begin("aux")
  );

  const unproven = implement(
    contract("owner_unproven", "unproven", Schema.Never),
    () => begin("unproven")
  );

  const retired = implement(
    contract("owner_retired", "retired", Schema.Never),
    () => begin("retired")
  );

  const join = implement(
    contract("owner_join", "join", SourceRefused),
    Effect.fn("Test.join")(function* join(value) {
      yield* begin("join");

      return yield* source
        .handler(value)
        .pipe(Effect.mapError((cause) => new SourceRefused({ cause })));
    })
  );

  const plain = [main, aux, join, source, unproven, retired] as const;

  const mounted = composeCartridges({
    stock: cartridge(plain).pick(
      {
        main: "owner_main",
        aux: "owner_aux",
        join: "owner_join",
        unproven: "owner_unproven",
      },
      ["mcp", "http", "code-mode"]
    ),
  });

  return { mounted, plain };
};

const allowed = (grants: ReadonlySet<string>, request: AuthorizationRequest) =>
  request.capabilityName === `owner_${request.action}` &&
  request.policyClass === "invoke" &&
  grants.has(request.action) &&
  decodeInput(request.input) &&
  request.input.tenant === witness.tenant &&
  request.input.product === witness.product;

export const scenario = (
  granted: readonly Grant[],
  other: readonly Grant[] = [],
  onEnter?: (action: string, revoke: (name: Grant) => void) => void
) => {
  const starts: string[] = [];
  const requests: AuthorizationRequest[] = [];
  const alpha = new Set<string>(granted);

  const revoke = (name: Grant) => {
    alpha.delete(name);
  };

  const { mounted, plain } = fixtures(starts, (action) =>
    onEnter?.(action, revoke)
  );

  const beta = new Set<string>(other);

  const principals = new Map([
    [alice.authorization, { caller: "alice", grants: alpha }],
    [bob.authorization, { caller: "bob", grants: beta }],
  ]);

  const authenticate: AuthenticateCaller = ({ authorization }) => {
    const principal =
      authorization === undefined ? undefined : principals.get(authorization);

    return Effect.succeed(
      principal && {
        caller: principal.caller,
        policy: {
          authorize: (request) =>
            Effect.sync(() => {
              requests.push(request);

              return allowed(principal.grants, request);
            }).pipe(
              Effect.flatMap((permit) =>
                permit
                  ? Effect.void
                  : Effect.fail(
                      AuthorizationDenied.refusal(
                        request.capabilityName,
                        "forbidden"
                      )
                    )
              )
            ),
        },
        witnesses: ({ action }) =>
          Effect.succeed(action === "unproven" ? [] : [witness]),
      }
    );
  };

  const mcpLayer = toCallerMcp(mounted.mcp.entries, authenticate).pipe(
    Layer.provide(serverLayer)
  );

  const code = callerCodeMode(mounted.codeMode.entries, authenticate);

  const http = callerHttpSurface("Private stock", mounted.http.entries, {
    authenticate,
    openapiPath: "/openapi.json",
  });

  return {
    starts,
    requests,
    mounted,
    plain,
    mcpLayer,
    code,
    http,
    authenticate,
    revoke,
  };
};

export const openHttp = Effect.fnUntraced(function* openHttp(
  http: ReturnType<typeof scenario>["http"]
) {
  const platform = Layer.mergeAll(
    Path.layer,
    Etag.layerWeak,
    HttpPlatform.layer
  ).pipe(Layer.provideMerge(FileSystem.layerNoop({})));

  const { handler, dispose } = HttpRouter.toWebHandler(
    HttpRouter.add("*", "/*", http()),
    { disableLogger: true }
  );

  yield* Effect.addFinalizer(() => Effect.promise(dispose));
  const context = yield* Layer.build(platform);

  return (request: Request) => handler(request, context);
});

export const httpRequest = (
  path: string,
  headers: Readonly<Record<string, string>> = alice,
  body?: typeof Input.Type
) =>
  new Request(
    `http://localhost${path}`,
    body === undefined
      ? { headers }
      : {
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify(body),
          method: "POST",
        }
  );
