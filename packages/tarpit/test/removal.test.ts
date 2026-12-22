import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const hostApp = `import { Effect } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { tarpit } from "./tarpit.ts";

const host = HttpServerRequest.HttpServerRequest.pipe(
  Effect.map((request) =>
    new URL(request.url, "http://host.invalid").pathname === "/"
      ? HttpServerResponse.text("host home")
      : HttpServerResponse.text("host 404", { status: 404 })
  )
);

export const openApp = tarpit({
  routes: { exact: ["/"], prefixes: [] },
  stage: "game",
}).pipe(Effect.map((protect) => protect(host)));
`;

const probe = `import { Effect } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { openApp } from "./src/app.ts";

const probes = [["GET", "/"], ["GET", "/about"], ["GET", "/.env"], ["GET", "/internal/archive"], ["POST", "/v1/sys/unseal"]];

const program = Effect.gen(function* () {
  const app = yield* openApp;
  const seen = [];
  for (const [method, path] of probes) {
    const request = new Request("https://host.invalid" + path, { method });
    const response = HttpServerResponse.toWeb(
      yield* app.pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)))
    );
    const body = yield* Effect.promise(() => response.text());
    seen.push([path, response.status, response.headers.get("x-robots-tag"), body.startsWith("host ") ? body : "decoy"]);
  }
  return seen;
});

console.log(JSON.stringify(await Effect.runPromise(program)));
`;

const Probed = Schema.fromJsonString(
  Schema.Array(
    Schema.Tuple([
      Schema.String,
      Schema.Natural,
      Schema.NullOr(Schema.String),
      Schema.String,
    ])
  )
);

const hostOnly = [
  ["/", 200, null, "host home"],
  ["/about", 404, null, "host 404"],
  ["/.env", 404, null, "host 404"],
  ["/internal/archive", 404, null, "host 404"],
  ["/v1/sys/unseal", 404, null, "host 404"],
];

const withDecoys = [
  ["/", 200, null, "host home"],
  ["/about", 404, null, "host 404"],
  ["/.env", 200, "noindex, nofollow", "decoy"],
  ["/internal/archive", 200, "noindex, nofollow", "decoy"],
  ["/v1/sys/unseal", 200, "noindex, nofollow", "decoy"],
];

const openHost = Effect.fnUntraced(function* openHost() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const packageRoot = path.resolve(import.meta.dirname, "..");
  const root = path.resolve(packageRoot, "../..");

  const readme = yield* fs.readFileString(path.join(packageRoot, "README.md"));

  const fallback =
    /## Remove the cartridge[\s\S]*?```ts\n(?<block>[\s\S]*?)```/u.exec(readme)
      ?.groups?.block ?? "";

  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "tarpit-removal-" });
  const modules = path.join(cwd, "node_modules");
  const cartridge = path.join(modules, "@rat-stack/tarpit");

  yield* fs.makeDirectory(path.join(cwd, "src"), { recursive: true });
  yield* fs.makeDirectory(path.join(modules, "@rat-stack"), {
    recursive: true,
  });
  yield* fs.symlink(
    path.join(root, "node_modules/effect"),
    path.join(modules, "effect")
  );
  yield* fs.symlink(packageRoot, cartridge);
  yield* fs.writeFileString(
    path.join(cwd, "package.json"),
    JSON.stringify({ private: true, type: "module" })
  );
  yield* fs.writeFileString(
    path.join(cwd, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        allowImportingTsExtensions: true,
        module: "NodeNext",
        moduleResolution: "NodeNext",
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        target: "ES2023",
      },
      include: ["src/**/*.ts"],
    })
  );
  yield* fs.writeFileString(path.join(cwd, "src/app.ts"), hostApp);
  yield* fs.writeFileString(path.join(cwd, "probe.mjs"), probe);

  const run = Effect.fnUntraced(function* run(
    command: string,
    args: readonly string[]
  ) {
    const child = yield* spawner.spawn(
      ChildProcess.make(command, args, { cwd })
    );

    const output = yield* Stream.mkString(Stream.decodeText(child.all));

    return { output, status: yield* child.exitCode };
  });

  return {
    fallback,
    probeHost: run(process.execPath, ["probe.mjs"]).pipe(
      Effect.flatMap(({ output }) => Schema.decodeEffect(Probed)(output))
    ),
    removePackage: fs.remove(cartridge),
    typecheck: run(path.join(root, "node_modules/.bin/effect-tsrs"), [
      "diagnostics",
      "--project",
      "tsconfig.json",
      "--strict",
      "--type-check",
    ]),
    writeSeam: (source: string) =>
      fs.writeFileString(path.join(cwd, "src/tarpit.ts"), source),
  };
});

const seamFor = (entry: string) =>
  `export { tarpit } from "@rat-stack/tarpit/${entry}";\n`;

it.layer(NodeServices.layer)("tarpit removal", (test) => {
  test.effect(
    "the host keeps its pages and loses every decoy once the package is deleted",
    () =>
      Effect.gen(function* removal() {
        const host = yield* openHost();
        expect(host.fallback).toContain("export const tarpit");
        expect(host.fallback).not.toContain("@rat-stack/");

        yield* host.writeSeam(seamFor("fake"));
        expect(yield* host.probeHost).toEqual(withDecoys);

        yield* host.writeSeam(seamFor("off"));
        expect(yield* host.probeHost).toEqual(hostOnly);

        yield* host.writeSeam(host.fallback);
        yield* host.removePackage;
        expect(yield* host.probeHost).toEqual(hostOnly);
      })
  );

  test.effect(
    "the host typechecks mounted and removed, and a leftover import fails",
    () =>
      Effect.gen(function* removalTypes() {
        const host = yield* openHost();

        yield* host.writeSeam(seamFor("cloudflare"));
        const mounted = yield* host.typecheck;
        expect(mounted.status, mounted.output).toBe(0);

        yield* host.removePackage;
        const leftover = yield* host.typecheck;
        expect(leftover.status).toBe(1);
        expect(leftover.output).toContain(
          "Cannot find module '@rat-stack/tarpit/cloudflare'"
        );

        yield* host.writeSeam(host.fallback);
        const removed = yield* host.typecheck;
        expect(removed.status, removed.output).toBe(0);
      })
  );
});
