import { createRequire } from "node:module";

import foldkitRecommended from "@foldkit/oxlint-plugin/recommended.json" with { type: "json" };
import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

const foldkitScope = (pattern: string) => `apps/web/src/${pattern}`;

const foldkitSeverity = ([rule, severity]: readonly [string, string]) => {
  if (severity === "error" || severity === "off") {
    return [rule, severity] as const;
  }

  throw new Error(
    `@foldkit/oxlint-plugin/recommended.json sets ${rule} to ${severity}. Map that severity in oxlint.config.ts before bumping the plugin.`
  );
};

const foldkitRules = (rules: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(rules).map(foldkitSeverity));

const foldkitOverrides = [
  {
    files: [foldkitScope("**/*.ts")],
    rules: foldkitRules(foldkitRecommended.rules),
  },
  ...foldkitRecommended.overrides.map(({ excludeFiles, files, rules }) => ({
    excludeFiles: excludeFiles?.map(foldkitScope),
    files: files.map(foldkitScope),
    rules: foldkitRules(rules),
  })),
];

export default defineConfig({
  extends: [core],
  ignorePatterns: [
    ...(core.ignorePatterns ?? []),
    ".agent_sources/**",
    ".agent-sources/**",
    "**/dist/**",
    "node_modules/**",
    ".pi/**",
    ".cursor/**",
    ".claude/**",
    "scripts/hooks/**",
    "tools/oxlint/anti-slop/**",
    "tools/oxlint/landmines/**",
    "skills/security-audit/**",
  ],
  jsPlugins: [
    { name: "foldkit", specifier: "@foldkit/oxlint-plugin" },
    createRequire(
      new URL("packages/core/package.json", import.meta.url)
    ).resolve("@xstate/effect/oxlint"),
    "./scripts/oxlint-plugin-effect-tests.ts",
    "./scripts/oxlint-plugin-no-comments.ts",
    {
      name: "rat-stack-boundaries",
      specifier: "./scripts/oxlint-plugin-boundaries.ts",
    },
    {
      name: "rat-stack-patterns",
      specifier: "./scripts/oxlint-plugin-patterns.ts",
    },
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    { name: "landmines", specifier: "./tools/oxlint/landmines/index.ts" },
    {
      name: "anti-slop-effect",
      specifier: "./tools/oxlint/anti-slop/effect/index.ts",
    },
  ],
  options: {
    typeAware: true,
  },
  overrides: [
    ...foldkitOverrides,
    {
      files: ["packages/catalog/**/*.ts", "apps/catalog/**/*.ts"],
      rules: {
        "unicorn/filename-case": [
          "error",
          { cases: { kebabCase: true, pascalCase: true } },
        ],
        "max-classes-per-file": ["error", 3],
      },
    },
    {
      files: ["packages/wiki/src/Wiki/**/*.ts"],
      rules: {
        "unicorn/filename-case": [
          "error",
          { cases: { kebabCase: true, pascalCase: true } },
        ],
      },
    },
    {
      files: [
        "**/*.{test,spec,test-d,spec-d}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "**/__tests__/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
      ],
      rules: {
        "promise/prefer-await-to-then": "off",
      },
    },
    {
      files: [
        "**/*.{test,spec,test-d,spec-d}.{mts,cts,mjs,cjs}",
        "**/__tests__/**/*.{mts,cts,mjs,cjs}",
      ],
      rules: {
        "no-empty-function": "error",
        "promise/prefer-await-to-then": "error",
      },
    },
    {
      files: [
        "apps/*/src/features/**",
        "apps/*/src/client/**",
        "apps/*/src/dev/features/**",
        "apps/*/src/dev/client/**",
      ],
      rules: {
        "rat-stack-boundaries/no-browser-server-imports": "error",
      },
    },
    {
      files: ["apps/*/src/features/**", "apps/*/src/dev/features/**"],
      rules: {
        "rat-stack-boundaries/no-feature-transport": "error",
      },
    },
    {
      files: [
        "apps/site/scripts/content-lib.ts",
        "apps/site/scripts/generate-content.ts",
        "apps/site/scripts/wiki-prose.ts",
      ],
      rules: {
        "rat-stack-patterns/audited-content-regex": "error",
      },
    },
  ],
  rules: {
    "anti-slop-effect/no-manual-effect-error-tag": "error",
    "anti-slop-effect/no-manual-tag-comparison": "error",
    "anti-slop-effect/no-manual-tagged-construction": "error",
    "anti-slop-effect/no-service-constructor-imports": "error",
    "anti-slop-effect/prefer-effect-match": "error",
    "anti-slop-effect/no-manual-tagged-type": "error",
    "anti-slop-effect/prefer-tagged-error-handling": "error",
    "anti-slop-effect/require-operation-span": "error",
    "anti-slop-effect/require-cause-when-narrowing": "error",
    "anti-slop/max-ternary-depth": "error",
    "anti-slop/no-array-filter-map": "error",
    "anti-slop/no-chained-type-assertions": "error",
    "anti-slop/no-conditional-empty-object-spread": "error",
    "anti-slop/no-known-value-widening": "error",
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-object-parameters": "error",
    "anti-slop/no-reduce-accumulator-copy": "error",
    "anti-slop/no-reflect-apply": "error",
    "anti-slop/no-reflect-get": "error",
    "anti-slop/no-runtime-typeof": "error",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/no-unknown-returns": "error",
    "anti-slop/no-unknown-type-aliases": "error",
    "anti-slop/no-unsafe-dictionary-type": "error",
    "anti-slop/no-widen-then-assert": "error",
    "anti-slop/require-readable-spacing": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",
    "effect-tests/no-manual-effect-runtime-in-tests": "error",
    "jsdoc/require-param-description": "off",
    "jsdoc/require-returns-description": "off",
    "landmines/no-fixed-sleep": "warn",
    "landmines/no-flake-masking": "warn",
    "landmines/no-flake-masking-timeout": ["warn", { check: "timeout" }],
    "landmines/no-test-doubles": "warn",
    "landmines/no-unsignaled-poll": "warn",
    "no-comments/directive-reason": "error",
    "no-comments/no-comments": "error",
    "oxc/no-accumulating-spread": "error",
    "promise/prefer-await-to-then": "error",
    "rat-stack-boundaries/no-browser-globals-on-server": "error",
    "rat-stack-boundaries/no-code-snippets-in-runtime": "error",
    "rat-stack-boundaries/no-core-adapters": "error",
    "rat-stack-boundaries/no-cross-layer-imports": "error",
    "rat-stack-boundaries/no-devtools-in-production": "error",
    "rat-stack-boundaries/no-hand-rolled-surface": "error",
    "rat-stack-patterns/acquire-release-constructs-in-acquire-body": "error",
    "rat-stack-patterns/contract-binding-matches-name": "error",
    "rat-stack-patterns/flag-removal-date": "error",
    "rat-stack-patterns/learn-snippet-idiom": "error",
    "rat-stack-patterns/no-hand-rolled-hex": "error",
    "rat-stack-patterns/no-module-level-mutable-state": "error",
    "rat-stack-patterns/no-shared-pending-cache": "error",
    "rat-stack-patterns/no-sleep-in-loop": "error",
    "rat-stack-patterns/retain-needs-stage-policy": "error",
    "rat-stack-patterns/shared-waiters": "error",
    "rat-stack-patterns/watch-effect-actors": "error",
    "typescript/promise-function-async": "off",
    "unicorn/no-useless-undefined": ["error", { checkArguments: true }],
    "unicorn/throw-new-error": "off",
    "xstate-effect/no-inline-effect": "error",
  },
});
