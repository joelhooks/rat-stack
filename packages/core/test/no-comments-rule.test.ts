// @effect-diagnostics nodeBuiltinImport:off -- These tests run the real oxlint binary against fixture files, so they use Node's file system and child process modules directly.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { fenceMessage } from "./fixtures/fence-message.js";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const oxlint = path.join(repoRoot, "node_modules/.bin/oxlint");

const plugin = path.join(repoRoot, "scripts/oxlint-plugin-no-comments.ts");

const effectDirective = ["@effect", "diagnostics"].join("-");

const lintFixed = (name: string, source: string) => {
  const directory = mkdtempSync(path.join(tmpdir(), "no-comments-"));
  const file = path.join(directory, name);
  const config = path.join(directory, ".oxlintrc.json");

  try {
    writeFileSync(file, source);
    writeFileSync(
      config,
      JSON.stringify({
        jsPlugins: [plugin],
        rules: { "no-comments/no-comments": "error" },
      })
    );

    const fix = spawnSync(oxlint, ["-c", config, "--fix", file], {
      encoding: "utf-8",
    });

    const recheck = spawnSync(oxlint, ["-c", config, file], {
      encoding: "utf-8",
    });

    return {
      fixed: readFileSync(file, "utf-8"),
      remaining: recheck.status,
      status: fix.status,
    };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

const lintReasons = (source: string) => {
  const directory = mkdtempSync(path.join(tmpdir(), "directive-reason-"));
  const file = path.join(directory, "sample.ts");
  const config = path.join(directory, ".oxlintrc.json");

  try {
    writeFileSync(file, source);
    writeFileSync(
      config,
      JSON.stringify({
        jsPlugins: [plugin],
        rules: { "no-comments/directive-reason": "error" },
      })
    );

    const run = spawnSync(oxlint, ["-c", config, "-f", "json", file], {
      encoding: "utf-8",
    });

    return {
      lines: [...run.stdout.matchAll(/"line":\s*(?<line>\d+)/gu)].map((match) =>
        Number(match.groups?.line)
      ),
      messages: [
        ...run.stdout.matchAll(/"message":\s*"(?<message>(?:[^"\\]|\\.)*)"/gu),
      ].map((match) => match.groups?.message ?? ""),
      status: run.status,
    };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

describe("directive-reason rule", () => {
  it("reports every disable directive without a reason after --", () => {
    const { lines, status } = lintReasons(
      [
        "// oxlint-disable-next-line no-debugger",
        "debugger;",
        "// eslint-disable-next-line no-debugger --",
        "debugger;",
        "/* oxlint-disable no-debugger */",
        "debugger; // oxlint-disable-line no-debugger --   ",
        "export {};",
        "",
      ].join("\n")
    );

    expect(status).not.toBe(0);
    expect(lines).toEqual([1, 3, 5, 6]);
  });

  it("passes directives with a reason and ignores strings that mention one", () => {
    const { lines, status } = lintReasons(
      [
        "// oxlint-disable-next-line no-debugger -- the debugger is the point",
        "debugger;",
        "/* eslint-disable no-debugger -- fixture file */",
        'export const quoted = "// oxlint-disable-next-line no-debugger";',
        "export const template = `/* eslint-disable */`;",
        "// oxlint-enable no-debugger",
        "",
      ].join("\n")
    );

    expect(lines).toEqual([]);
    expect(status).toBe(0);
  });

  it("reports every Effect diagnostic directive without a reason as a fence message", () => {
    const { lines, messages, status } = lintReasons(
      [
        `// ${effectDirective}-next-line globalDate:off`,
        "export const a = Date.now();",
        `// ${effectDirective} nodeBuiltinImport:off --`,
        `/* ${effectDirective}-next-line globalDate:off */`,
        "export const b = Date.now();",
        `// ${effectDirective}-next-line globalDate:off -- the clock is the subject`,
        "export const c = Date.now();",
        `export const quoted = "// ${effectDirective} globalDate:off";`,
        "",
      ].join("\n")
    );

    expect(status).not.toBe(0);
    expect(lines).toEqual([1, 3, 4]);
    expect(messages).toHaveLength(3);

    for (const message of messages) {
      expect(fenceMessage(message), message).toBeDefined();
      expect(message).toContain("@effect-diagnostics-next-line");
    }
  });
});

describe("no-comments rule", () => {
  it("removes prose and folds a reason into the directive it explains", () => {
    const { fixed, remaining } = lintFixed(
      "sample.ts",
      [
        "// A module header that goes away.",
        "export const answer = 42;",
        "",
        "export const run = (value: string) => {",
        "  // The platform owns this boundary.",
        "  // oxlint-disable-next-line no-debugger",
        "  debugger;",
        "  return value; // a trailing note",
        "};",
        "",
      ].join("\n")
    );

    expect(fixed).toBe(
      [
        "export const answer = 42;",
        "",
        "export const run = (value: string) => {",
        "  // oxlint-disable-next-line no-debugger -- The platform owns this boundary.",
        "  debugger;",
        "  return value;",
        "};",
        "",
      ].join("\n")
    );
    expect(remaining).toBe(0);
  });

  it("keeps TypeScript directives and folds a reason into them", () => {
    const { fixed, remaining } = lintFixed(
      "sample.ts",
      [
        "// The fixture needs a string here.",
        "// @ts-expect-error",
        'export const wrong: number = "x";',
        "// @ts-ignore -- kept so ban-ts-comment can report it",
        'export const other: number = "y";',
        "",
      ].join("\n")
    );

    expect(fixed).toBe(
      [
        "// @ts-expect-error -- The fixture needs a string here.",
        'export const wrong: number = "x";',
        "// @ts-ignore -- kept so ban-ts-comment can report it",
        'export const other: number = "y";',
        "",
      ].join("\n")
    );
    expect(remaining).toBe(0);
  });

  it("keeps a SAFETY invariant on one line", () => {
    const { fixed, remaining } = lintFixed(
      "safety.ts",
      [
        "const wide: string | number = 1;",
        "// SAFETY: the value above is a number",
        "// literal, so the assertion cannot lie.",
        "export const narrow = wide as number;",
        "",
      ].join("\n")
    );

    expect(fixed).toContain(
      "// SAFETY: the value above is a number literal, so the assertion cannot lie.\nexport const narrow"
    );
    expect(remaining).toBe(0);
  });

  it("leaves triple-slash references and JS type tags alone", () => {
    const source = [
      '/// <reference path="./globals.d.ts" />',
      "",
      "/**",
      " * @param {string} command",
      " * @returns {string}",
      " */",
      "export const same = (command) => command;",
      "",
    ].join("\n");

    const { fixed, remaining } = lintFixed("policy.js", source);

    expect(fixed).toBe(source);
    expect(remaining).toBe(0);
  });
});
