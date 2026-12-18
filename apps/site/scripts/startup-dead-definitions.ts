import { Effect, Schema } from "effect";

export const deadDefinitions = [
  "assetDirectoryForBuild",
  "catalogStack",
  "openContact",
  "openCommittedContact",
  "icebergSink",
  "memoryServices",
] as const;

export class StartupDeadDefinition extends Schema.TaggedError<
  StartupDeadDefinition,
  { readonly brand: unique symbol }
>()("StartupDeadDefinition", {
  names: Schema.Array(Schema.String),
  worker: Schema.String,
}) {
  override get message() {
    return `The ${this.worker} Worker bundle contains build, operator or test definitions: ${this.names.join(", ")}. A module-level \`Effect.fn\` call cannot tree-shake, so each one runs on every cold start and can carry private-key or deploy-time code into a public Worker. Fix: move the definition into a module the Worker never imports, or make it a plain function, as in \`apps/site/scripts/startup-dead-definitions.ts\`.`;
  }
}

const spanNamePattern = (name: string) =>
  new RegExp(`[\`"']${name}[\`"']\\)\\(`, "u");

export const assertNoDeadDefinitions = (worker: string, source: string) => {
  const names = deadDefinitions.filter((name) =>
    spanNamePattern(name).test(source)
  );

  return names.length === 0
    ? Effect.void
    : Effect.fail(new StartupDeadDefinition({ names, worker }));
};
