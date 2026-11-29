import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";

const allowedFocus = "focus-visible:outline-accent";

const pink = /#(?:ff1493|c8006e|ff69b4)\b/giu;

const accentUtility =
  /[\w!:[\]&.-]*\b(?:accent|bg|border(?:-[xyseblrt])?|caret|decoration|divide|fill|from|inset-ring|inset-shadow|outline|placeholder|ring(?:-offset)?|shadow|stroke|text|to|via)-(?:on-accent|accent(?:-text)?)(?:\/[\w.]+)?!?/gu;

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

const accentViolations = (source: string) =>
  [...source.matchAll(pink), ...source.matchAll(accentUtility)].flatMap(
    ([match]) => (match === allowedFocus ? [] : [match])
  );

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
    files.filter((file) => /\.(?:ts|css)$/u.test(file)),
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
            ...accentViolations(source),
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

it("rejects accent colours outside focus, including dark mode", () => {
  expect(
    accentViolations("focus-visible:outline-accent text-accent-text #ff69b4")
  ).toEqual(["#ff69b4", "text-accent-text"]);
});

it("rejects colour overrides but permits arbitrary font sizes", () => {
  expect(
    arbitraryColours(
      "text-[13px] text-[length:revert] text-[#c00] bg-[red] bg-(--page) [color:red]"
    )
  ).toEqual(["text-[#c00]", "bg-[red]", "bg-(--page)", "[color:red]"]);
});
