// @effect-diagnostics-next-line nodeBuiltinImport:off -- This source seam checks the real workspace manifests without importing code from the app.
import { readFileSync } from "node:fs";

import { Result } from "effect";
import { expect, it } from "vitest";

import { ratStackMdfxRegistry } from "../src/rat-stack.ts";

const schemaBodies = (source: string) =>
  Array.from(
    source.matchAll(
      /^ {2}(?<name>[A-Z][A-Za-z0-9]*):\s*(?:\{\s*children: "(?:none|markdown)",\s*props:\s*)?Schema\.Struct\(\{(?<fields>[^}]*?)\}\)/gmu
    ),
    ({ groups }) => [
      groups?.name,
      groups?.fields?.replaceAll(/"[^"]*"|\s+|,(?=\s*$)/gu, (token) =>
        token.startsWith('"') ? token : ""
      ),
    ]
  );

const byName = (left: string, right: string) => left.localeCompare(right);

it("keeps the standalone registry aligned with the migration manifest's names and Schema fields", () => {
  const manifest = schemaBodies(
    readFileSync(
      new URL(
        "../../../apps/site/scripts/migration-islands.ts",
        import.meta.url
      ),
      "utf-8"
    )
  );

  const standalone = schemaBodies(
    readFileSync(new URL("../src/rat-stack.ts", import.meta.url), "utf-8")
  );

  expect(manifest.map(([name]) => name ?? "").toSorted(byName)).toEqual(
    Object.keys(ratStackMdfxRegistry).toSorted(byName)
  );
  const manifestRef = manifest.find(([name]) => name === "Ref")?.[1];
  expect(manifestRef).toBe("id:Schema.String,page:Schema.String");

  const legacy = { id: "Claim_1", page: "/lore/example" };
  expect(ratStackMdfxRegistry.Ref.decode(legacy)).toEqual(
    Result.succeed({ props: legacy, text: "/lore/example#Claim_1" })
  );
  expect(Object.fromEntries(standalone)).toEqual(
    Object.fromEntries(manifest.filter(([name]) => name !== "Ref"))
  );
});
