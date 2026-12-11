import { registerHooks } from "node:module";

const replacement = new URL("og-faults.ts", import.meta.url).href;

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "@rat-stack/og"
      ? { shortCircuit: true, url: replacement }
      : nextResolve(specifier, context),
});
