import { expect } from "@effect/vitest";
import {
  CodeBuildFailed,
  CodeRangeOutOfBounds,
} from "@rat-stack/code-snippets";
import { Console, Effect, FileSystem, Path } from "effect";
import { assert } from "vitest";

import { parseLorePage } from "../scripts/content-lib.ts";
import { GitSnapshotError } from "../scripts/git-snapshot.ts";
import {
  AssetDeploymentError,
  assetDirectoryForBuild,
} from "../src/asset-directory.ts";
import {
  checkLinks,
  excerpt,
  pin,
  prepare,
  route,
  source,
  sourcePath,
} from "./page.ts";
import type { build, fixture } from "./page.ts";

export const verifyFences = Effect.fnUntraced(function* verifyFences(
  input: Effect.Success<ReturnType<typeof fixture>>,
  { manifest, resource }: Effect.Success<ReturnType<typeof build>>
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const brokenLink = resource.text.replace(route, "/lore/vanished");
  expect(() => {
    checkLinks(brokenLink);
  }).toThrow("resolves to unserved route /lore/vanished");
  yield* Console.log("Links rejected an unserved route /lore/vanished.");
  expect(() =>
    parseLorePage(sourcePath, source.replace("group: concept", "group: system"))
  ).toThrow("system pages live in .brain/areas");
  yield* Console.log(
    "Frontmatter rejected a system page outside .brain/areas."
  );

  const badRange = yield* prepare(
    input,
    source.replace("27-31", "9000-9001")
  ).pipe(Effect.flip);

  assert.instanceOf(badRange, CodeBuildFailed);
  expect(badRange.failures).toHaveLength(1);
  const failure = badRange.failures?.[0];
  assert.instanceOf(failure, CodeRangeOutOfBounds);
  expect(failure.path).toBe(excerpt);
  yield* Console.log("Excerpt rejected lines 9000-9001.", failure.fix);

  const absent = yield* prepare(
    input,
    source.replace(pin, "0".repeat(40))
  ).pipe(Effect.flip);

  assert.instanceOf(absent, GitSnapshotError);
  expect(absent.reason).toBe("Code snapshot preflight failed");
  expect(absent.message).toContain("Missing snapshot entry");
  expect(absent.message).toContain(`${"0".repeat(40)}:${excerpt}`);
  yield* Console.log(absent.entry);
  const file = path.join(input.root, excerpt);
  const original = yield* fs.readFileString(file);
  yield* fs.writeFileString(file, `${original}\n`);
  const stale = yield* prepare(input, source).pipe(Effect.flip);
  assert.instanceOf(stale, GitSnapshotError);
  expect(stale.reason).toBe("Code snapshot preflight failed");
  expect(stale.message).toContain(
    `stale or missing source fingerprint: ${excerpt}`
  );
  yield* Console.log(stale.entry);
  yield* fs.writeFileString(file, original);

  const { directory } = input;
  const { generation } = manifest;
  const manifestPath = path.join(directory, "manifest.json");

  const check = assetDirectoryForBuild(directory, {
    generation,
    pages: [route],
  });

  const baseline = yield* fs.readFileString(manifestPath);

  for (const [reason, broken] of [
    ["generation", { ...manifest, generation: "previous" }],
    [
      "routes",
      {
        ...manifest,
        pages: manifest.pages.map((page) => ({ ...page, markdown: "/old.md" })),
      },
    ],
  ] as const) {
    yield* fs.writeFileString(manifestPath, JSON.stringify(broken));
    const error = yield* Effect.flip(check);
    assert.instanceOf(error, AssetDeploymentError);
    expect(error).toMatchObject({
      reason,
      path: manifestPath,
    });
    yield* Console.log(
      `AssetDeploymentError rejected manifest.json for ${reason}.`
    );
  }

  yield* fs.writeFileString(manifestPath, baseline);
  yield* check;
});
