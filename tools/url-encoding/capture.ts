import assert from "node:assert/strict";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node module and exit hooks require synchronous access to the source and fixture.
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const inputs: string[] = [];
  Object.assign(globalThis, { recordUrl: (url: string) => inputs.push(url) });
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);

      if (!url.endsWith("/apps/site/scripts/markdown-html.ts")) {
        return result;
      }

      const source = readFileSync(new URL(url), "utf-8");
      const declaration = /export const encodeUrl = [^\n]+=> \{/u;
      assert.match(source, declaration);

      return {
        ...result,
        source: source.replace(declaration, "$& globalThis.recordUrl(url);"),
      };
    },
  });
  process.on("exit", (code) => {
    if (code === 0) {
      assert.ok(inputs.length > 0);
      writeFileSync(
        new URL("inputs.json", import.meta.url),
        JSON.stringify(inputs)
      );
    }
  });
}
