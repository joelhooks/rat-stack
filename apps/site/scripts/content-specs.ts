import {
  brainSourceStem,
  isBrainSource,
  listBrainSources,
} from "@rat-stack/lore/wiki-compiler";
import { Effect, FileSystem } from "effect";

import { buildError } from "./content-error.ts";

const path = process.getBuiltinModule("node:path");

export const handLorePath =
  ".brain/resources/lore/services-capture-dependencies.mdfx";

export const resolveSourcePath = Effect.fn("resolveSourcePath")(
  function* resolveSourcePath(root: string, sourcePath: string) {
    if (!isBrainSource(sourcePath)) {
      return sourcePath;
    }

    const fs = yield* FileSystem.FileSystem;
    const stem = brainSourceStem(sourcePath);
    const candidates = [`${stem}.svx`, `${stem}.mdfx`];

    const entries: string[] = [];

    for (const candidate of candidates) {
      const exists = yield* fs
        .exists(path.join(root, candidate))
        .pipe(
          Effect.mapError((cause) =>
            buildError("resolve Brain source", candidate, cause)
          )
        );

      if (exists) {
        entries.push(candidate);
      }
    }

    const files = yield* listBrainSources(entries);

    return files[0] ?? sourcePath;
  }
);

export interface SourceSpec {
  readonly description: string;
  readonly routePath: `/${string}`;
  readonly sourcePath: string;
  readonly title: string;
}

export const lawSpecs: readonly SourceSpec[] = [
  {
    description:
      "For changing the repo: what you may change, which commands to run, and which changes need approval.",
    routePath: "/AGENTS.md",
    sourcePath: "AGENTS.md",
    title: "Agent rules for rat-stack (AGENTS.md)",
  },
  {
    description: "What this starter is for and what a useful copy should keep.",
    routePath: "/VISION.md",
    sourcePath: "VISION.md",
    title: "Purpose and boundaries of rat-stack (VISION.md)",
  },
  {
    description:
      "What is in the repo, how the example works, and how to run it.",
    routePath: "/README.md",
    sourcePath: "README.md",
    title: "Build and run rat-stack (README.md)",
  },
  {
    description:
      "How to pin an unpublished package and when to remove the local copy.",
    routePath: "/vendor/README.md",
    sourcePath: "vendor/README.md",
    title: "Dependency vendoring rules (vendor/README.md)",
  },
  {
    description:
      "Dated Effect 4 source studies from September 2026; current versions live in pins.md.",
    routePath: "/resources/effect-4-reference-projects",
    sourcePath: ".brain/resources/effect-4-reference-projects.mdfx",
    title: "Effect 4 study: September 2026",
  },
  {
    description:
      "Historical Effect rc.115 proposal and implementation receipts from 2026-09-18; use the one-capability-every-surface lore page for the current pattern.",
    routePath: "/resources/schema-projections-and-code-mode",
    sourcePath: ".brain/resources/schema-projections-and-code-mode.mdfx",
    title: "Schema projections: 2026-09-18 history",
  },
  {
    description:
      "Turn on learn mode: your own agent explains rat-stack ideas during real work and keeps progress local.",
    routePath: "/learn",
    sourcePath: ".brain/resources/learn-mode.mdfx",
    title: "Learn rat-stack from your own agent",
  },
  {
    description:
      "Check search counts and video consent with generated browser actions, then choose the right test layer for server races.",
    routePath: "/resources/bombadil-ui-property-tests",
    sourcePath: ".brain/resources/bombadil-ui-property-tests.mdfx",
    title: "Property tests for the UI with Bombadil",
  },
  {
    description: "How the current lint rules draw their syntax boundaries.",
    routePath: "/resources/lint-rule-limits",
    sourcePath: ".brain/resources/lint-rule-limits.mdfx",
    title: "Oxlint rule limits",
  },
  {
    description: "Public repositories that share rat-stack's prerelease lines.",
    routePath: "/resources/peers",
    sourcePath: ".brain/resources/peers.mdfx",
    title: "Effect + Alchemy peers",
  },
  {
    description:
      "Source-grounded patterns from repos on nearby Effect and Alchemy pins.",
    routePath: "/resources/same-version-repos",
    sourcePath: ".brain/resources/same-version-repos.mdfx",
    title: "Effect + Alchemy peer patterns",
  },
];
