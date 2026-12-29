import assert from "node:assert/strict";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Run one isolated process at a time under GNU time to capture its peak RSS.
import { spawnSync } from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Stage the same fixture and read the RSS file synchronously between child processes.
import { readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { availableParallelism, loadavg } from "node:os";

import { Schema } from "effect";

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({
        bytes: Schema.Int,
        cold: Schema.Finite,
        warm: Schema.Finite,
      }),
      Schema.Struct({
        bytes: Schema.Int,
        inputBytes: Schema.Int,
        inputs: Schema.Int,
        synthetic: Schema.Int,
        fastPath: Schema.Int,
        unchanged: Schema.Int,
      }),
    ])
  )
);

const read = (file: string) => readFileSync(file, "utf-8");

const renderer = read("source/apps/site/scripts/markdown-html.ts");

const first = renderer.indexOf("const urlSafe =");

const last = renderer.indexOf("const text =", first);

assert.ok(first !== -1 && last > first);

const original = stripTypeScriptTypes(renderer.slice(first, last));

writeFileSync(
  "fixture.mjs",
  `${original}\nexport const inputs = ${read("inputs.json")};`
);

for (const name of ["tuned", "bench", "worker"]) {
  writeFileSync(`${name}.mjs`, stripTypeScriptTypes(read(`${name}.ts`)));
}

const sample = (command: string[], lane: string) => {
  writeFileSync("lane.mjs", `export default "${lane}";`);
  const [load] = loadavg();

  const child = spawnSync(
    "/usr/bin/time",
    ["-f", "%M", "-o", "rss", ...command],
    {
      encoding: "utf-8",
    }
  );

  const log = child.stdout + child.stderr;
  assert.equal(child.status, 0, log);
  const result = log.split("\n").find((line) => line.startsWith("{"));
  assert.ok(result !== undefined, log);
  const value = decode(result);
  const peakKiB = Number(read("rss"));
  process.stdout.write(
    `${JSON.stringify({ lane, load, peakKiB, ...value })}\n`
  );

  return { value, peakKiB };
};

interface Row {
  lane: string;
  peakKiB: number;
  cold: number;
  warm: number;
}

const summary = (rows: Row[], metric: "cold" | "warm" | "peakKiB") => {
  const [min, lower, upper, max] = rows
    .map((row) => row[metric])
    .toSorted((a, b) => a - b);

  assert.ok(
    min !== undefined &&
      lower !== undefined &&
      upper !== undefined &&
      max !== undefined
  );
  const median = (lower + upper) / 2;

  return { min, median, max, floor: (max - min) / (2 * median) };
};

const workerd = process.argv.at(2);

assert.ok(workerd !== undefined);

const lanes = ["current", "tuned", "wasm"];

for (const command of [
  [process.execPath, "node.ts"],
  [workerd, "test", "worker.capnp"],
]) {
  process.stdout.write(`${command.at(-1)} ${availableParallelism()}\n`);
  const control = sample(command, "verify");
  assert.ok("inputs" in control.value);
  const block = [...lanes, ...lanes.toReversed()];

  const rows = [...block, ...block].map((lane) => {
    const { value, peakKiB } = sample(command, lane);
    assert.equal(value.bytes, control.value.bytes);
    assert.ok("cold" in value);

    return { lane, peakKiB, cold: value.cold, warm: value.warm };
  });

  for (const metric of ["cold", "warm", "peakKiB"] as const) {
    const report = (name: string) =>
      summary(
        rows.filter((row) => row.lane === name),
        metric
      );

    const current = report("current");
    const tuned = report("tuned");
    const wasm = report("wasm");
    const delta = (wasm.median - tuned.median) / tuned.median;
    const floor = Math.max(tuned.floor, wasm.floor);
    process.stdout.write(
      `${metric} ${JSON.stringify({ current, tuned, wasm, delta, floor })}\n`
    );
  }
}
