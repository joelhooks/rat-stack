import { Effect, Schema } from "effect";

const operatorTail =
  /^(?:src|dist)\/Contact\/(?:ContactOperator|EvidenceOperator)\.[cm]?[jt]s$/u;

const swagRoots = ["packages/swag/", "@rat-stack/swag/"] as const;

const isOperatorModule = (module: string) =>
  swagRoots.some((root) => {
    const at = module.lastIndexOf(root);

    return (
      at !== -1 &&
      (at === 0 || module[at - 1] === "/") &&
      operatorTail.test(module.slice(at + root.length))
    );
  });

export class StartupOperatorModule extends Schema.TaggedError<
  StartupOperatorModule,
  { readonly brand: unique symbol }
>()("StartupOperatorModule", {
  modules: Schema.Array(Schema.String),
  worker: Schema.String,
}) {
  override get message() {
    return `The ${this.worker} Worker bundle imports swag operator modules: ${this.modules.join(", ")}. They open sealed contacts and evidence with the drop's private key, which only the operator script holds. Fix: import sealing from \`ContactSeal\` or \`EvidenceSeal\`, and keep \`ContactOperator\` and \`EvidenceOperator\` out of Worker code.`;
  }
}

export const assertNoOperatorModules = (
  worker: string,
  modules: readonly string[]
) => {
  const imported = modules.filter(isOperatorModule);

  return imported.length === 0
    ? Effect.void
    : Effect.fail(new StartupOperatorModule({ modules: imported, worker }));
};
