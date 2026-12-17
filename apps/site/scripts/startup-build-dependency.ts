import { Effect, Schema } from "effect";

export class StartupBuildDependency extends Schema.TaggedError<
  StartupBuildDependency,
  { readonly brand: unique symbol }
>()("StartupBuildDependency", { modules: Schema.Array(Schema.String) }) {
  override get message() {
    return `A Worker bundle includes Node-only or build-only modules: ${this.modules.join(", ")}. These dependencies require a different runtime or add build tools to cold starts. Fix: use \`@rat-stack/code-mode/cloudflare\` for the sandbox and move content generation to \`apps/site/scripts\`.`;
  }
}

export const assertBuildOnlyModules = (modules: readonly string[]) => {
  const forbidden = modules.filter(
    (module) =>
      module.includes("/@foldkit/markdown/") ||
      module.includes("/@foldkit+markdown@") ||
      module.includes("/code-snippets/") ||
      module.includes("/shiki/") ||
      module.includes("/shiki@") ||
      module.includes("/@shikijs/") ||
      module.includes("/packages/spec/") ||
      module.includes("/@rat-stack/spec/") ||
      module.includes("/spock-cli/") ||
      module.includes("/spock-cli@") ||
      /\/(?:code-mode\/(?:src|dist)\/node|capability\/(?:src|dist)\/(?:subprocess-layer|sandbox-subprocess))\.[jt]s$/u.test(
        module
      ) ||
      module.includes("/capability/vectors/") ||
      module.includes("/packages/og/") ||
      module.includes("/@rat-stack/og/") ||
      module.includes("/satori/") ||
      module.includes("/satori@") ||
      module.includes("/@resvg/") ||
      module.includes("/@resvg+resvg-js@")
  );

  return forbidden.length === 0
    ? Effect.void
    : Effect.fail(new StartupBuildDependency({ modules: forbidden }));
};
