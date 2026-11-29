import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";

import { siteStylesheet } from "./cafe-parity.js";
import { leafCssRules, rootCustomProperties } from "./css-selectors.js";

const classSource = /\.[cm]?[jt]sx?$/u;

const allowedFocus = "focus-visible:outline-accent";

const pink = /#(?:ff1493|c8006e|ff69b4)\b/giu;

const accentSuffix = /-(?:on-accent|accent(?:-text)?)(?:\/[\w.[\]%]+)?!?$/u;

const accentInArbitraryClass =
  /\[[^\]\s]*var\(--(?:color-)?(?:on-)?accent[^\]\s]*\]/gu;

const arbitraryUtility =
  /\b(?<utility>accent|bg|border(?:-[xyseblrt])?|caret|decoration|divide|fill|from|inset-ring|inset-shadow|outline|placeholder|ring(?:-offset)?|shadow|stroke|text|to|via)-(?<value>\[[^\]\s]+\]|\(--[^)\s]+\))/gu;

const arbitraryProperty =
  /\[(?:[\w-]*color|background|border(?:-[\w-]+)?|box-shadow|fill|outline|stroke|text-shadow):[^\]\s]+\]/gu;

const sizingValue =
  /^\[(?:(?:length:)?-?\d+(?:\.\d+)?(?:px|rem|em|ch|vw|vh|%)|length:revert)\]$/u;

const accentVariable = /\bvar\(--(?:color-)?(?:on-)?accent\b/u;

const accentMappings = new Set([
  "--color-accent: var(--accent);",
  "--color-accent-text: var(--accent-text);",
  "--color-on-accent: var(--on-accent);",
]);

const accentCssViolations = (file: string, source: string) =>
  file.endsWith(".css")
    ? source.split("\n").flatMap((rawLine) => {
        const line = rawLine.trim();

        const violates =
          accentVariable.test(line) &&
          !(file === "tailwind.css" && accentMappings.has(line)) &&
          !(
            file === "institute/player/controls/styles.css" &&
            line === "outline: 2px solid var(--accent, currentcolor);"
          );

        return violates ? [line] : [];
      })
    : [];

const accentViolations = (source: string) => [
  ...[...source.matchAll(pink), ...source.matchAll(accentInArbitraryClass)].map(
    ([value]) => value
  ),
  ...source
    .split(/[\s"'\u0060<>]+/u)
    .filter((token) => token !== allowedFocus && accentSuffix.test(token)),
];

const arbitraryColours = (source: string) => [
  ...[...source.matchAll(arbitraryUtility)].flatMap(([match, utility, value]) =>
    utility === "text" && sizingValue.test(value ?? "") ? [] : [match]
  ),
  ...[...source.matchAll(arbitraryProperty)].map(([match]) => match),
];

const browserSources = Effect.gen(function* browserSources() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("../src/", import.meta.url));
  const files = yield* fs.readDirectory(root, { recursive: true });

  return yield* Effect.forEach(
    files.filter((file) => classSource.test(file) || file.endsWith(".css")),
    (file) =>
      fs
        .readFileString(path.join(root, file))
        .pipe(Effect.map((source) => ({ file, source })))
  );
});

it.layer(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))(
  "browser colour fence",
  (test) => {
    test.effect("uses hot pink only on the allowed focus utility", () =>
      Effect.gen(function* checkAccent() {
        const sources = yield* browserSources;

        const violations = sources.flatMap(({ file, source }) =>
          [
            ...(classSource.test(file)
              ? accentViolations(source)
              : [...source.matchAll(pink)].map(([value]) => value)),
            ...accentCssViolations(file, source),
          ].map(
            (value) =>
              `${file}: \`${value}\` uses pink outside the allowed focus utility. Hot pink marks focus and copy controls. Fix: use \`focus-visible:outline-accent\` for focus or a neutral token elsewhere.`
          )
        );

        expect(violations).toEqual([]);
      })
    );

    test.effect("uses named colours in Tailwind classes", () =>
      Effect.gen(function* checkColours() {
        const sources = yield* browserSources;

        const violations = sources.flatMap(({ file, source }) =>
          arbitraryColours(source).map(
            (value) =>
              `${file}: \`${value}\` sets an arbitrary colour. Literal colours bypass theme and accent checks. Fix: use a named utility such as \`text-muted-foreground\` from \`apps/web/src/tailwind.css\`.`
          )
        );

        expect(violations).toEqual([]);
      })
    );
  }
);

const accentSelectors = new Set([
  ":focus-visible",
  ".table-wrapper:focus-visible",
  ".copy:focus-visible",
  ".copy-primary",
  ".copy .icon-done",
  ".copy:has(.icon-done:not([hidden]))",
  ".copy-primary .icon-done",
  ".copy.copy-primary:has(.icon-done:not([hidden]))",
  ".institute-controls :is(button,select,input,[tabindex]):focus-visible",
  String.raw`.focus-visible\:outline-accent:focus-visible`,
]);

const definesAccentToken = /^--(?:accent(?:-text)?|on-accent):/u;

const emitsAccent =
  /var\(--(?:color-)?(?:on-)?accent|#(?:ff1493|c8006e|ff69b4)\b/iu;

const emittedAccentViolations = (css: string) =>
  leafCssRules(css).flatMap(({ selector, declarations }) => {
    const illegal = declarations.some(
      (declaration) =>
        emitsAccent.test(declaration) &&
        !(selector === ":root" && definesAccentToken.test(declaration)) &&
        !accentSelectors.has(selector)
    );

    return illegal ? [selector] : [];
  });

it.layer(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))(
  "built browser styles",
  (test) => {
    test.effect("emits accent only for copy controls and focus", () =>
      Effect.gen(function* checkBuiltAccent() {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;
        const root = paths.resolve(import.meta.dirname, "../dist/client");
        const files = yield* fs.readDirectory(root, { recursive: true });
        const styles = files.filter((file) => file.endsWith(".css"));

        expect(styles.length).toBeGreaterThan(0);

        const violations = yield* Effect.all(
          styles.map((file) =>
            fs
              .readFileString(paths.join(root, file))
              .pipe(
                Effect.map((css) =>
                  emittedAccentViolations(css).map(
                    (selector) => `${file}: ${selector}`
                  )
                )
              )
          )
        );

        expect(
          violations.flat(),
          "Emitted CSS paints hot pink outside the allowed selectors. Pink marks focus and copy controls. Fix: replace the offending utility with a neutral token in `apps/web/src`."
        ).toEqual([]);
      })
    );
  }
);

it.live("maps Tailwind utilities to unconditional root tokens", () =>
  Effect.gen(function* checkTailwindTokens() {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const siteCss = yield* siteStylesheet;

    const tailwindCss = yield* fs.readFileString(
      paths.resolve(import.meta.dirname, "../src/tailwind.css")
    );

    const tokens = new Set([
      ...rootCustomProperties(siteCss),
      ...rootCustomProperties(tailwindCss),
    ]);

    const references = [
      ...tailwindCss.matchAll(/var\(\s*(?<token>--[\w-]+)/gu),
    ];

    expect(references.length).toBeGreaterThan(0);

    const missing = references.flatMap(([, token = ""]) =>
      tokens.has(token) ? [] : [token]
    );

    expect(
      missing,
      "Tailwind utilities lack unconditional :root tokens. CSS drops declarations with missing variables. Fix: declare the token in `apps/web/src/tailwind.css` or `apps/site/src/rat.css`, or point the mapping at an existing one."
    ).toEqual([]);
  }).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)))
);

it("rejects accent colours outside focus, including dark mode", () => {
  expect(
    accentViolations(
      "focus-visible:outline-accent text-accent-text dark:drop-shadow-accent dark:text-shadow-on-accent [--x:var(--accent)] #ff69b4"
    )
  ).toEqual([
    "#ff69b4",
    "[--x:var(--accent)]",
    "text-accent-text",
    "dark:drop-shadow-accent",
    "dark:text-shadow-on-accent",
  ]);
});

it("rejects colour overrides but permits arbitrary font sizes", () => {
  expect(
    arbitraryColours(
      "text-[13px] text-[length:revert] text-[#c00] bg-[red] bg-(--page) [color:red]"
    )
  ).toEqual(["text-[#c00]", "bg-[red]", "bg-(--page)", "[color:red]"]);
});
