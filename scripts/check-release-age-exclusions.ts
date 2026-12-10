// @effect-diagnostics-next-line nodeBuiltinImport:off -- The CLI reads pnpm's effective config from its installed binary.
import { execFileSync } from "node:child_process";

import { NodeRuntime } from "@effect/platform-node";
import { Clock, Effect, Option, Schema } from "effect";

import { NpmRegistryUnreachable } from "./npm-registry-unreachable.ts";
import type { ReleaseAgeConfig } from "./release-age.ts";
import {
  defaultWindowMinutes,
  exactPin,
  millisecondsPerMinute,
  PublishTimes,
  ReleaseAgeConfigJson,
} from "./release-age.ts";

type RequestPackument = (
  url: string,
  options: { readonly signal: AbortSignal }
) => Promise<Response>;

const Packument = Schema.Struct({ time: PublishTimes });

const unpublished: typeof Packument.Type = { time: {} };

class NpmMetadataUnavailable extends Schema.TaggedError<
  NpmMetadataUnavailable,
  { readonly brand: unique symbol }
>()("NpmMetadataUnavailable", { status: Schema.Finite }) {}

const publishedVersions = Effect.fnUntraced(
  function* publishedVersions(name: string, request: RequestPackument) {
    const signal = yield* Effect.abortSignal;

    const response = yield* Effect.tryPromise({
      catch: (cause) =>
        new NpmRegistryUnreachable({ cause, packageName: name }),
      try: () =>
        request(`https://registry.npmjs.org/${encodeURIComponent(name)}`, {
          signal,
        }),
    });

    if (response.status === 404) {
      return unpublished;
    }

    if (!response.ok) {
      return yield* new NpmMetadataUnavailable({ status: response.status });
    }

    const body: unknown = yield* Effect.tryPromise({
      catch: (cause) =>
        new NpmRegistryUnreachable({ cause, packageName: name }),
      try: () => response.json(),
    });

    return yield* Schema.decodeUnknownEffect(Packument)(body);
  },
  (_) => Effect.scoped(_),
  Effect.timeout("30 seconds"),
  (_) => Effect.option(_)
);

export const checkReleaseAgeExclusions = Effect.fnUntraced(
  function* checkReleaseAgeExclusions(
    config: typeof ReleaseAgeConfig.Type,
    now: number,
    request: RequestPackument = fetch
  ) {
    const violations: string[] = [];
    const warnings: string[] = [];

    const windowMinutes = config.minimumReleaseAge ?? defaultWindowMinutes;
    const cutoff = now - windowMinutes * millisecondsPerMinute;

    const pins = (config.minimumReleaseAgeExclude ?? []).flatMap((entry) => {
      const pin = exactPin.exec(entry)?.groups;

      if (pin?.name === undefined || pin.version === undefined) {
        violations.push(
          `Release-age exclusion \`${entry}\` is not an exact pin. A name or range can exempt future releases. Fix: remove it or replace it with an exact \`package@version\` in \`pnpm-workspace.yaml\`.`
        );

        return [];
      }

      return [{ name: pin.name, version: pin.version }];
    });

    const names = new Set(pins.map(({ name }) => name));

    const results = yield* Effect.forEach(
      names,
      (name) =>
        publishedVersions(name, request).pipe(
          Effect.map((metadata) => [name, metadata] as const)
        ),
      { concurrency: 4 }
    );

    const registry = new Map(results);

    for (const { name, version } of pins) {
      const result = registry.get(name);
      const label = `Release-age exclusion \`${name}@${version}\``;

      if (result === undefined || Option.isNone(result)) {
        warnings.push(
          `Warning: ${label} was not checked because npm publish times are unavailable.`
        );
        continue;
      }

      const publishedAt = Date.parse(result.value.time[version] ?? "");

      if (!Number.isFinite(publishedAt)) {
        warnings.push(`Warning: ${label} has no known npm publish time.`);
      } else if (publishedAt < cutoff) {
        violations.push(
          `${label} is stale. Its npm publish time is older than the ${windowMinutes}-minute release-age window. Fix: remove the entry from \`minimumReleaseAgeExclude\` in \`pnpm-workspace.yaml\`.`
        );
      }
    }

    return { violations, warnings };
  }
);

if (import.meta.main) {
  NodeRuntime.runMain(
    Effect.gen(function* runReleaseAgeCheck() {
      const json = execFileSync("pnpm", ["config", "list", "--json"], {
        encoding: "utf-8",
      });

      const config = yield* Schema.decodeEffect(ReleaseAgeConfigJson)(json);

      const now = yield* Clock.currentTimeMillis;

      const { violations, warnings } = yield* checkReleaseAgeExclusions(
        config,
        now
      );

      for (const message of [...warnings, ...violations]) {
        process.stderr.write(`${message}\n`);
      }

      if (violations.length > 0) {
        process.exitCode = 1;
      }
    })
  );
}
