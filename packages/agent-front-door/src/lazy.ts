import { Context, Effect, Layer } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";

export const lazyMcpRoutes = <E, R>(
  loadMcpSurface: Effect.Effect<Layer.Layer<never, E, R>>
) =>
  HttpRouter.use(
    Effect.fnUntraced(function* registerLazyMcp(router) {
      const services = yield* Effect.context<R>();

      const scope = yield* Effect.scope;
      const memoMap = yield* Layer.makeMemoMap;

      // oxlint-disable-next-line rat-stack-patterns/no-shared-pending-cache -- The Mischief router's layer scope owns this cache: one dynamic import and one MCP sub-router build over services captured at router construction, with no request-bound I/O.
      const mcp = yield* Effect.cached(
        loadMcpSurface.pipe(
          Effect.flatMap((surface) =>
            Layer.buildWithMemoMap(
              Layer.provideMerge(surface, HttpRouter.layer),
              memoMap,
              scope
            )
          ),
          Effect.map((context) =>
            // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- HttpRouter declares asHttpEffect's error as unknown upstream; the MCP transport answers every request itself, so a failure here is a defect.
            Context.get(context, HttpRouter.HttpRouter)
              .asHttpEffect()
              .pipe(Effect.orDie)
          ),
          Effect.provideContext(services),
          Effect.orDie
        )
      );

      yield* router.add("*", "/mcp", Effect.flatten(mcp));
    })
  );
