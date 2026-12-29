import { expect } from "@effect/vitest";
import { Console, Effect, FileSystem, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert } from "vitest";

import {
  linkDependency,
  readFallback,
  readManifest,
} from "../../../packages/core/test/fixtures/removal.ts";
import { siteCartridges } from "../../../scripts/cartridge-seams.ts";
import { publishedRoute } from "../scripts/agent-discovery.ts";
import { route, workspace } from "./page.ts";

const probe = `
import assert from "node:assert/strict";
import { discoveryPaths, bindLegacyMcp } from "./src/agent-front-door.ts";
import { publishedRoute, markdownDiscoveryLinks } from "./scripts/agent-discovery.ts";
import { Effect } from "effect";
assert.deepEqual(discoveryPaths, []);
assert.equal(await Effect.runPromise(bindLegacyMcp), undefined);
assert.equal(publishedRoute("/mcp"), false, "Removed MCP route is still published");
assert.equal(publishedRoute("${route}"), true);
assert.deepEqual(markdownDiscoveryLinks("${route}"), [
  {href: "${route}", rel: "alternate", type: "text/markdown"}
]);
`;

const check = Effect.fnUntraced(function* check(cwd: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const handle = yield* spawner.spawn(
    ChildProcess.make(process.execPath, ["--input-type=module", "-e", probe], {
      cwd,
    })
  );

  const output = yield* Stream.mkString(Stream.decodeText(handle.all));

  return { output, status: yield* handle.exitCode };
});

export const removeFrontDoor = Effect.fnUntraced(function* removeFrontDoor(
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entry = siteCartridges.find((item) => item.name === "agent-front-door");
  assert.isDefined(entry);
  const original = path.join(workspace, "apps/site");
  const site = path.join(root, "apps/site");
  const seam = path.join(root, entry.seam);
  const { replacement } = yield* readFallback(workspace, entry.name);

  const manifest = yield* readManifest(
    yield* fs.readFileString(path.join(original, "package.json"))
  );

  expect(publishedRoute("/mcp")).toBe(true);

  const dependencies = Object.fromEntries(
    Object.entries(manifest.dependencies).filter(
      ([name]) => name !== entry.specifier
    )
  );

  const packageFile = path.join(site, "package.json");
  yield* fs.makeDirectory(path.dirname(seam), { recursive: true });
  yield* fs.makeDirectory(path.join(site, "scripts"));
  yield* linkDependency(original, site, "effect");

  for (const file of [
    "scripts/agent-discovery.ts",
    "src/content-links.ts",
    "src/content-routes.ts",
    "src/agent-front-door-off.ts",
  ]) {
    yield* fs.copyFile(path.join(original, file), path.join(site, file));
  }

  yield* fs.symlink(
    "agent-front-door-off.ts",
    path.join(site, "src/agent-front-door-off.js")
  );
  yield* fs.writeFileString(
    packageFile,
    JSON.stringify({ ...manifest, dependencies })
  );
  yield* fs.writeFileString(seam, replacement);
  const clean = yield* check(site);
  expect(clean.status, clean.output).toBe(0);
  yield* Console.log(
    "Removed agent-front-door. The page keeps its Markdown link without MCP or agent discovery."
  );

  yield* fs.writeFileString(packageFile, JSON.stringify(manifest));
  const leak = yield* check(site);
  expect(leak.status).not.toBe(0);
  expect(leak.output).toContain(
    "AssertionError [ERR_ASSERTION]: Removed MCP route is still published"
  );
  yield* Console.log(
    "Discovery rejected a retained manifest dependency. Removed MCP route is still published."
  );
  yield* fs.writeFileString(
    packageFile,
    JSON.stringify({ ...manifest, dependencies })
  );

  yield* fs.writeFileString(
    seam,
    `${replacement}\nimport "${entry.specifier}";`
  );
  const retained = yield* check(site);
  expect(retained.status).not.toBe(0);
  expect(retained.output).toContain("ERR_MODULE_NOT_FOUND");
  expect(retained.output).toContain(`Cannot find package '${entry.specifier}'`);
  yield* Console.log(
    `Isolation rejected a retained import. Cannot find package '${entry.specifier}'.`
  );
});
