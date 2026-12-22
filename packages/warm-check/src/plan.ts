import { Effect, FileSystem, Match, Option, Path, Schema } from "effect";

import { sourcePattern } from "./checkout.js";
import type { CheckInput } from "./contracts.js";
import { TargetNotInProject } from "./errors/target-not-in-project.js";
import { TargetOutsideCheckout } from "./errors/target-outside-checkout.js";
import { TargetRequired } from "./errors/target-required.js";
import { UnknownRevision } from "./errors/unknown-revision.js";
import { runCommand } from "./run-command.js";

export interface ProjectCheck {
  readonly config: string;
  readonly files: readonly string[];
}

export interface CheckPlan {
  readonly projects: readonly ProjectCheck[];
  readonly unchecked: readonly string[];
}

export interface PlanContext<E, R> {
  readonly configs: readonly string[];
  readonly root: string;
  readonly rootsOf: (config: string) => Effect.Effect<readonly string[], E, R>;
}

const Manifest = Schema.fromJsonString(
  Schema.Struct({ name: Schema.optionalKey(Schema.String) })
);

const decodeManifest = Schema.decodeUnknownOption(Manifest);

const insideCheckout = Effect.fnUntraced(function* insideCheckout(
  root: string,
  target: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const refused = () => new TargetOutsideCheckout({ target });

  const resolved = yield* fs
    .realPath(path.resolve(root, target))
    .pipe(Effect.mapError(refused));

  return resolved === root || resolved.startsWith(`${root}${path.sep}`)
    ? resolved
    : yield* refused();
});

const projectConfig = Effect.fnUntraced(function* projectConfig(
  root: string,
  configs: readonly string[],
  target: string | undefined
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  if (target !== undefined) {
    for (const file of configs.filter((config) =>
      config.endsWith(`${path.sep}package.json`)
    )) {
      const manifest = decodeManifest(
        yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""))
      );

      const config = path.join(path.dirname(file), "tsconfig.json");

      if (
        Option.exists(manifest, ({ name }) => name === target) &&
        configs.includes(config)
      ) {
        return config;
      }
    }
  }

  const resolved =
    target === undefined ? root : yield* insideCheckout(root, target);

  const config = configs.includes(resolved)
    ? resolved
    : path.join(resolved, "tsconfig.json");

  return configs.includes(config) && !config.endsWith("package.json")
    ? config
    : yield* new TargetNotInProject({ target: target ?? "tsconfig.json" });
});

const changedFiles = Effect.fnUntraced(function* changedFiles(
  root: string,
  revision: string
) {
  const path = yield* Path.Path;
  const refused = () => new UnknownRevision({ revision });

  if (revision.startsWith("-")) {
    return yield* refused();
  }

  const listings = yield* Effect.forEach(
    [
      [
        "diff",
        "--name-only",
        "--relative",
        "--diff-filter=d",
        "-z",
        revision,
        "--",
      ],
      ["ls-files", "--others", "--exclude-standard", "-z"],
    ],
    (args) =>
      runCommand(root, "git", args).pipe(
        Effect.mapError(refused),
        Effect.filterOrFail(({ exit }) => exit === 0, refused)
      ),
    { concurrency: 2 }
  );

  return [...new Set(listings.flatMap(({ stdout }) => stdout.split("\0")))]
    .filter((file) => sourcePattern.test(file))
    .toSorted()
    .map((file) => path.join(root, file));
});

export const planCheck = Effect.fnUntraced(function* planCheck<E, R>(
  { configs, root, rootsOf }: PlanContext<E, R>,
  { scope, target }: CheckInput
) {
  const path = yield* Path.Path;
  const known = new Map<string, readonly string[]>();

  const owner = Effect.fnUntraced(function* owner(file: string) {
    let directory = path.dirname(file);

    while (directory === root || directory.startsWith(`${root}${path.sep}`)) {
      const config = path.join(directory, "tsconfig.json");

      if (configs.includes(config)) {
        const roots = known.get(config) ?? (yield* rootsOf(config));
        known.set(config, roots);

        if (roots.includes(file)) {
          return Option.some(config);
        }
      }

      directory = path.dirname(directory);
    }

    return Option.none<string>();
  });

  const planFiles = Effect.fnUntraced(function* planFiles(
    files: readonly string[]
  ) {
    const projects = new Map<string, string[]>();
    const unchecked: string[] = [];

    for (const file of files) {
      const config = yield* owner(file);

      if (Option.isSome(config)) {
        projects.set(config.value, [
          ...(projects.get(config.value) ?? []),
          file,
        ]);
      } else {
        unchecked.push(path.relative(root, file));
      }
    }

    return {
      projects: [...projects].map(([config, owned]) => ({
        config,
        files: owned,
      })),
      unchecked,
    } satisfies CheckPlan;
  });

  return yield* Match.value(scope).pipe(
    Match.when(
      "file",
      Effect.fnUntraced(function* planFile() {
        if (target === undefined) {
          return yield* new TargetRequired({ scope });
        }

        const plan = yield* planFiles([yield* insideCheckout(root, target)]);

        return plan.projects.length === 0
          ? yield* new TargetNotInProject({ target })
          : plan;
      })
    ),
    Match.when(
      "changed",
      Effect.fnUntraced(function* planChanged() {
        return yield* planFiles(yield* changedFiles(root, target ?? "HEAD"));
      })
    ),
    Match.when(
      "project",
      Effect.fnUntraced(function* planProject() {
        const config = yield* projectConfig(root, configs, target);

        return {
          projects: [{ config, files: yield* rootsOf(config) }],
          unchecked: [],
        } satisfies CheckPlan;
      })
    ),
    Match.exhaustive
  );
});
