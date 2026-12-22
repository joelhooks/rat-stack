import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { decoyPaths, defaultDecoyPaths } from "../src/decoys.ts";
import {
  freshPorts,
  hostRequest,
  listeningDecoys,
  mount,
  visitor,
} from "./fixtures/host.ts";

const publicDecoys = [
  "/.git/HEAD",
  "/.git/config",
  "/.git/logs/HEAD",
  "/.git/refs/heads/main",
  "/.env",
  "/.env.local",
  "/.env.production",
  "/terraform.tfstate",
  "/v1/sys/seal-status",
  "/v1/sys/unseal",
  "/internal/archive",
];

const operatorPaths = [
  "/admin",
  "/admin/hits",
  "/admin/alarms",
  "/tarpit",
  "/healthz",
  "/metrics",
  "/openapi.json",
  "/llms.txt",
  "/robots.txt",
  "/.well-known/security.txt",
  "/.well-known/acme-challenge/token",
  "/mcp",
];

const methods = Schema.Literals(["GET", "HEAD", "POST", "PUT", "DELETE"]);

const segments = Arbitrary.array(
  Arbitrary.schema(
    Schema.Literals([
      ".env",
      ".git",
      "HEAD",
      "admin",
      "archive",
      "config",
      "internal",
      "mcp",
      "sys",
      "unseal",
      "v1",
    ])
  ),
  { maxLength: 4, minLength: 1 }
);

const listening = new Set(
  listeningDecoys.map(([method, path]) => `${method} ${path}`)
);

it("the default decoys are the reviewed list and MCP is opt-in", () => {
  expect(defaultDecoyPaths).toEqual(publicDecoys);
  expect(decoyPaths).toEqual([...publicDecoys, "/mcp"]);
});

it.effect.prop(
  "the tarpit answers its listed decoys and nothing else",
  { method: methods, segments },
  ({ method, segments: parts }) =>
    Effect.gen(function* unlistedPaths() {
      const { handle } = yield* mount();
      const path = `/${parts.join("/")}`;
      const reply = yield* handle(hostRequest(path, { method }), visitor);

      expect(Option.isSome(reply), `${method} ${path}`).toBe(
        listening.has(`${method} ${path}`)
      );
    }).pipe(freshPorts())
);

it.effect("there is no operator route to find", () =>
  Effect.gen(function* noOperatorRoutes() {
    const { handle } = yield* mount();

    for (const path of operatorPaths) {
      for (const method of ["GET", "POST"]) {
        const reply = yield* handle(hostRequest(path, { method }), visitor);
        expect(Option.isNone(reply), `${method} ${path}`).toBe(true);
      }
    }
  }).pipe(freshPorts())
);

it.layer(NodeServices.layer)("package boundary", (test) => {
  test.effect("only the Cloudflare entry reaches Alchemy", () =>
    Effect.gen(function* packageImports() {
      const fs = yield* FileSystem.FileSystem;
      const source = new URL("../src/", import.meta.url).pathname;
      const reaching: string[] = [];
      const packages = new Set<string>();

      for (const file of yield* fs.readDirectory(source)) {
        const text = yield* fs.readFileString(`${source}/${file}`);

        const imported = [...text.matchAll(/from "(?<from>[^."][^"]*)"/gu)].map(
          (match) => match.groups?.from ?? ""
        );

        const external = imported.filter(
          (name) => !/^effect(?:\/|$)/u.test(name)
        );

        if (external.length > 0) {
          reaching.push(file);
        }

        for (const name of external) {
          packages.add(name);
        }
      }

      expect(reaching).toEqual(["cloudflare.ts"]);
      expect([...packages].toSorted()).toEqual([
        "@alchemy.run/cloudflare",
        "alchemy/Random",
        "alchemy/RuntimeContext",
        "node:path",
        "node:url",
      ]);
    })
  );
});
