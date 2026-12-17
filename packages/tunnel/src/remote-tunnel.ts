import { CloudflareEnvironment, Tunnel } from "@alchemy.run/cloudflare";
import type { CloudflareOpContext } from "@distilled.cloud/cloudflare";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Layer, Option, Predicate, Schema } from "effect";

export const RemoteTunnelAttributes = Schema.Struct({
  accountId: Schema.String,
  tunnelId: Schema.String,
  tunnelName: Schema.String,
});

type RemoteTunnelResource = Resource<
  "Cloudflare.RemoteTunnel",
  { name: string; configSrc: "cloudflare" },
  typeof RemoteTunnelAttributes.Type
>;

export const RemoteTunnel = Resource<RemoteTunnelResource>(
  "Cloudflare.RemoteTunnel"
);

class MissingTunnelId extends Schema.TaggedError<
  MissingTunnelId,
  { readonly brand: unique symbol }
>()("MissingTunnelId", { tunnelName: Schema.String }) {
  override get message() {
    return `Cloudflare returned no ID for ${this.tunnelName}. DNS cannot target this tunnel. Fix: check the tunnel in Cloudflare before retrying.`;
  }
}

export const remoteTunnelProvider = Provider.effect(
  RemoteTunnel,
  Effect.gen(function* provider() {
    const environment = yield* CloudflareEnvironment;
    const api = yield* Effect.context<CloudflareOpContext>();

    const client = (accountId: string) =>
      Tunnel.readWriteClient({
        accountId: Effect.succeed(accountId),
        authorize: (request) => Effect.provideContext(request, api),
      });

    const observe = Effect.fn("RemoteTunnel.observe")(function* observe(
      output: RemoteTunnelResource["Attributes"] | undefined
    ) {
      if (!output) {
        return Option.none();
      }

      const { accountId, tunnelId } = output;

      const found = yield* client(accountId)
        .get(tunnelId)
        .pipe(
          Effect.asSome,
          Effect.catchTag("TunnelNotFound", () => Effect.succeedNone)
        );

      if (
        Option.isNone(found) ||
        Predicate.isNotNullish(found.value.deletedAt)
      ) {
        return Option.none();
      }

      return Option.some({
        accountId,
        tunnelId,
        tunnelName: found.value.name ?? output.tunnelName,
      });
    });

    return {
      stables: ["accountId", "tunnelId"],
      read: Effect.fn("RemoteTunnel.read")(function* read({ output }) {
        const observed = yield* observe(output);

        return Option.getOrUndefined(observed);
      }),
      diff: Effect.fn("RemoteTunnel.diff")(function* diff({ output, news }) {
        const { accountId } = yield* environment;

        return output &&
          isResolved(news) &&
          (output.accountId !== accountId || output.tunnelName !== news.name)
          ? ({ action: "replace" } as const)
          : undefined;
      }),
      reconcile: Effect.fn("RemoteTunnel.reconcile")(function* reconcile({
        news,
        output,
      }) {
        const existing = yield* observe(output);

        if (Option.isSome(existing)) {
          return existing.value;
        }

        const { accountId } = yield* environment;

        const { id } = yield* client(accountId).create({
          name: news.name,
          configSrc: news.configSrc,
        });

        if (Predicate.isNullish(id) || id === "") {
          return yield* new MissingTunnelId({ tunnelName: news.name });
        }

        return { accountId, tunnelId: id, tunnelName: news.name };
      }),
      delete: Effect.fn("RemoteTunnel.delete")(function* remove({ output }) {
        const existing = yield* observe(output);

        if (Option.isSome(existing)) {
          const { accountId, tunnelId } = existing.value;
          yield* client(accountId).delete(tunnelId);
        }
      }),
    };
  })
).pipe(Layer.provide(RuntimeContext.phantom));
