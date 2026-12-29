import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import { encodeUrl, inputs } from "./fixture.mjs";
import lane from "./lane.mjs";
import { isSafe, tuned } from "./tuned.ts";

const synthetic = function* synthetic() {
  yield* [
    "",
    "%",
    "%%20",
    "%2g%0",
    "%aa%AF",
    "a b",
    "\uFEFF",
    "🐀".repeat(4096),
  ];

  const chars = [
    ...Array.from({ length: 128 }, (_, i) => String.fromCodePoint(i)),
    "%ff",
    "%25",
    "é",
    "漢",
    "🐀",
    "\uD800",
    "\uDFFF",
  ];

  for (const left of chars) {
    for (const right of chars) {
      yield `/${left}${right}?q=%${left}${right}#`;
    }
  }
};

const guest = (module: WebAssembly.Module, capacity: number) => {
  assert.equal(WebAssembly.Module.imports(module).length, 0);

  const instance = new WebAssembly.Instance(module);
  const methods = WebAssembly.Module.exports(module);

  const isFunction = (
    value: WebAssembly.ExportValue | undefined
  ): value is (...args: number[]) => number | undefined =>
    methods.some(
      ({ name, kind }) =>
        kind === "function" && instance.exports[name] === value
    );

  const {
    memory,
    blood_alloc: allocate,
    encode,
    __wasm_call_ctors: initialize,
  } = instance.exports;

  assert.ok(memory instanceof WebAssembly.Memory);
  assert.ok(isFunction(allocate));
  assert.ok(isFunction(encode));
  assert.ok(isFunction(initialize));
  initialize();
  const start = Number(allocate(capacity * 4, 16));
  assert.ok(Number.isInteger(start) && start > 0);
  const target = new Uint8Array(memory.buffer, start, capacity);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });

  return (url: string) => {
    const { read, written } = encoder.encodeInto(url, target);
    assert.equal(read, url.length);

    const length = Number(
      encode(start, written, start + capacity, 3 * capacity)
    );

    assert.ok(
      Number.isInteger(length) && length >= written && length <= written * 3
    );

    return decoder.decode(
      new Uint8Array(memory.buffer, start + capacity, length)
    );
  };
};

const capacityFor = (urls: readonly string[]) => {
  let longest = 0;

  for (const url of urls) {
    longest = Math.max(longest, url.length);
  }

  return 3 * longest;
};

const byteLength = (urls: readonly string[]) => {
  let total = 0;

  for (const url of urls) {
    total += Buffer.byteLength(url);
  }

  return total;
};

const verify = (module: WebAssembly.Module) => {
  const cases = [...inputs, ...synthetic()];
  const wasm = guest(module, capacityFor(cases));

  for (const [index, url] of cases.entries()) {
    const expected = Buffer.from(encodeUrl(url));
    assert.ok(
      expected.equals(Buffer.from(tuned(url))),
      `TypeScript at ${index}`
    );
    assert.ok(expected.equals(Buffer.from(wasm(url))), `WASM at ${index}`);
  }

  return {
    inputs: inputs.length,
    synthetic: cases.length - inputs.length,
    unchanged: inputs.filter((url) => encodeUrl(url) === url).length,
    inputBytes: byteLength(inputs),
    bytes: byteLength(inputs.map(encodeUrl)),
    fastPath: inputs.filter(isSafe).length,
  };
};

const pass = (encode: typeof encodeUrl) => {
  let total = 0;

  for (const url of inputs) {
    const output = encode(url);
    total += output.length;
  }

  return total;
};

export const run = (load: () => WebAssembly.Module) => {
  if (lane === "verify") {
    return verify(load());
  }

  const capacity = capacityFor(inputs);
  const begin = performance.now();

  const encode = {
    current: () => encodeUrl,
    tuned: () => tuned,
    wasm: () => guest(load(), capacity),
  }[lane]();

  const bytes = pass(encode);
  const cold = performance.now() - begin;
  pass(encode);
  const repeats = 16;
  const start = performance.now();
  let sum = 0;

  for (let i = 0; i < repeats; i += 1) {
    sum += pass(encode);
  }

  const warm = (performance.now() - start) / repeats;
  assert.equal(sum, bytes * repeats);
  assert.ok(cold > 0 && warm > 0);

  return { cold, warm, bytes };
};
