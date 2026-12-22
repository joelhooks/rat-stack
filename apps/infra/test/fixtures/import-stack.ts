// @effect-diagnostics nodeBuiltinImport:off -- This probe is its own Node process and replaces the builtins an impure import would reach.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { Effect, Predicate, Schema } from "effect";

const attempts: string[] = [];

const refusal = (operation: string) => {
  attempts.push(operation);

  return new Error(`Importing the Stack attempted ${operation}`);
};

const refusals = (owner: string, methods: readonly string[]) =>
  Object.fromEntries(
    methods.map((method) => [
      method,
      () => {
        throw refusal(`${owner}.${method}`);
      },
    ])
  );

const writes = [
  "appendFile",
  "cp",
  "mkdir",
  "mkdtemp",
  "rename",
  "rm",
  "symlink",
  "unlink",
  "writeFile",
];

Object.assign(
  childProcess,
  refusals("child_process", [
    "exec",
    "execFile",
    "execFileSync",
    "execSync",
    "fork",
    "spawn",
    "spawnSync",
  ])
);

Object.assign(
  fs,
  refusals("fs", [
    ...writes,
    ...writes.map((method) => `${method}Sync`),
    "createWriteStream",
  ])
);

Object.assign(
  fs.promises,
  Object.fromEntries(
    writes.map((method) => [
      method,
      () => Promise.reject(refusal(`fs.promises.${method}`)),
    ])
  )
);

Object.assign(net.Socket.prototype, refusals("net.Socket", ["connect"]));

syncBuiltinESMExports();

const decodeModule = Schema.decodeUnknownSync(
  Schema.Struct({ default: Schema.Unknown })
);

const entry = process.argv.at(2) ?? "";

const stack = decodeModule(await import(pathToFileURL(entry).href));

process.once("beforeExit", () => {
  process.stdout.write(
    JSON.stringify({
      attempts,
      isEffect: Effect.isEffect(stack.default),
      stackName: Predicate.hasProperty(stack.default, "stackName")
        ? stack.default.stackName
        : null,
    })
  );
});
