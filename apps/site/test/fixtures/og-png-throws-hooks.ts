import { registerHooks } from "node:module";

const replacement = new URL("og-png-throws.ts", import.meta.url).href;

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "@rat-stack/og"
      ? { shortCircuit: true, url: replacement }
      : nextResolve(specifier, context),
});
