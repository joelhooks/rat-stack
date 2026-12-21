import { Context, Effect, Layer } from "effect";
import { McpServer } from "effect/ai";

import { Authorize } from "./authorize.js";
import { callerView, CurrentCaller } from "./caller-view.js";
import type { AuthenticateCaller, CallerAuthority } from "./caller-view.js";
import { addressOf } from "./mount-address.js";
import type { Projectable } from "./mount-address.js";
import { toRequestToolkit } from "./to-toolkit.js";

class McpCaller extends Context.Service<
  McpCaller,
  CallerAuthority | undefined
>()("@rat-stack/capability/caller-mcp/McpCaller") {}

export const toCallerMcp = <
  const Caps extends readonly Projectable<"mcp">[],
  R,
>(
  entries: Caps,
  authenticate: AuthenticateCaller<R>
) => {
  const byName = new Map(entries.map((entry) => [addressOf(entry), entry]));
  const { toolkit, layer } = toRequestToolkit(entries);

  const auth = McpServer.middleware<{ provides: McpCaller }>()(
    (effect, { headers }) =>
      authenticate(headers).pipe(
        Effect.flatMap((caller) => {
          const identified = effect.pipe(
            Effect.provideService(McpCaller, caller),
            Effect.provideService(CurrentCaller, caller?.caller ?? null)
          );

          return caller === undefined
            ? identified
            : Effect.provideService(identified, Authorize, caller.policy);
        })
      )
  );

  const visibility = McpServer.visibility(
    Effect.fn("CallerMcp.visible")(function* visible({
      target,
    }: McpServer.MiddlewareOptions) {
      const caller = yield* McpCaller;
      const entry = byName.get(target);

      if (caller === undefined || entry === undefined) {
        return false;
      }

      const view = yield* callerView(caller, "mcp", [entry]);

      return view.length > 0;
    })
  );

  return McpServer.toolkit(toolkit).pipe(
    Layer.provide(visibility.combine(auth).layer),
    Layer.provide(layer),
    Layer.provide(Authorize.denyAll)
  );
};
