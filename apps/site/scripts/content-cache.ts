import { CodeSnippet } from "@rat-stack/code-snippets";
import type { CodeFence, Diagnostics } from "@rat-stack/code-snippets";
import { Effect, FileSystem, Path, Schema } from "effect";

import type { ContentBlock } from "./content-blocks.ts";
import type { DebtLintResult } from "./content-lib.ts";
import type { GlossaryFirstUseWarning } from "./glossary-first-use.ts";
import type { UnlinkedProse } from "./unlinked-mentions.ts";
import type { WikiProseWarning } from "./wiki-prose.ts";
import { writeFileAtomically } from "./write-file-atomically.ts";

const DebtLintEntrySchema = Schema.Struct({
  directive: Schema.String,
  file: Schema.String,
  kind: Schema.String,
  line: Schema.Finite,
  reason: Schema.UndefinedOr(Schema.String),
});

const DebtLintResultSchema = Schema.Struct({
  entries: Schema.Array(DebtLintEntrySchema),
  fileCount: Schema.Finite,
  ruleCount: Schema.Finite,
});

const DiagnosticsEntrySchema = Schema.Struct({
  line: Schema.Finite,
  message: Schema.String,
  sourcePath: Schema.String,
});

const CodeFenceSchema = Schema.Struct({
  lang: Schema.optional(Schema.NullOr(Schema.String)),
  line: Schema.Finite,
  meta: Schema.optional(Schema.NullOr(Schema.String)),
  value: Schema.String,
});

const UnlinkedProseSchema = Schema.Struct({
  context: Schema.String,
  offset: Schema.Finite,
  text: Schema.String,
});

const CompiledBodySchema = Schema.Struct({
  bodyHtml: Schema.String,
  linkedLoreRoutes: Schema.Array(Schema.String),
  linkedLoreTerms: Schema.Array(
    Schema.Struct({
      target: Schema.String,
      term: Schema.String,
    })
  ),
  unlinkedProse: Schema.Array(UnlinkedProseSchema),
});

const ContentBlockSchema = Schema.Struct({
  end: Schema.Finite,
  id: Schema.String,
  start: Schema.Finite,
  text: Schema.String,
});

const GlossaryWarningSchema = Schema.Struct({
  file: Schema.String,
  line: Schema.Finite,
  target: Schema.String,
  term: Schema.String,
});

const WikiWarningSchema = Schema.Union([
  Schema.Struct({
    file: Schema.String,
    kind: Schema.Literals(["em-dash", "hedge", "history"]),
    line: Schema.Finite,
    match: Schema.String,
  }),
  Schema.Struct({
    count: Schema.Finite,
    file: Schema.String,
    kind: Schema.Literals(["paragraph", "sentence"]),
    limit: Schema.Finite,
    line: Schema.Finite,
  }),
]);

const CachePayloadSchema = Schema.Struct({
  agentPages: Schema.Record(Schema.String, Schema.String),
  blocks: Schema.Record(Schema.String, Schema.Array(ContentBlockSchema)),
  codeFences: Schema.Record(Schema.String, Schema.Array(CodeFenceSchema)),
  codeSpans: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  compiledBodies: Schema.Record(Schema.String, CompiledBodySchema),
  debtLint: Schema.optional(
    Schema.Struct({
      key: Schema.String,
      value: DebtLintResultSchema,
    })
  ),
  deriveAgent: Schema.Record(Schema.String, Schema.String),
  fenceHighlights: Schema.Record(Schema.String, Schema.String),
  firstUseWarnings: Schema.Record(
    Schema.String,
    Schema.Array(GlossaryWarningSchema)
  ),
  internalLinkChecks: Schema.Record(Schema.String, Schema.Boolean),
  loreLinks: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  preparedCode: Schema.optional(
    Schema.Struct({
      diagnostics: Schema.Array(DiagnosticsEntrySchema),
      key: Schema.String,
      snippets: Schema.Array(Schema.Tuple([Schema.String, CodeSnippet])),
    })
  ),
  salt: Schema.String,
  wikiWarnings: Schema.Record(Schema.String, Schema.Array(WikiWarningSchema)),
});

type CachePayload = typeof CachePayloadSchema.Type;

export interface CachedCompiledBody {
  readonly bodyHtml: string;
  readonly linkedLoreRoutes: readonly string[];
  readonly linkedLoreTerms: readonly {
    readonly target: string;
    readonly term: string;
  }[];
  readonly unlinkedProse: readonly UnlinkedProse[];
}

export interface ContentCache {
  readonly getAgentPage: (key: string) => string | undefined;
  readonly setAgentPage: (key: string, value: string) => void;
  readonly getBlocks: (key: string) => readonly ContentBlock[] | undefined;
  readonly setBlocks: (key: string, value: readonly ContentBlock[]) => void;
  readonly getCodeFences: (key: string) => readonly CodeFence[] | undefined;
  readonly setCodeFences: (key: string, value: readonly CodeFence[]) => void;
  readonly getCodeSpans: (key: string) => readonly string[] | undefined;
  readonly setCodeSpans: (key: string, value: readonly string[]) => void;
  readonly getCompiledBody: (key: string) => CachedCompiledBody | undefined;
  readonly setCompiledBody: (key: string, value: CachedCompiledBody) => void;
  readonly getDebtLint: (key: string) => DebtLintResult | undefined;
  readonly setDebtLint: (key: string, value: DebtLintResult) => void;
  readonly getDeriveAgent: (key: string) => string | undefined;
  readonly setDeriveAgent: (key: string, value: string) => void;
  readonly getFenceHighlight: (key: string) => string | undefined;
  readonly setFenceHighlight: (key: string, value: string) => void;
  readonly getFirstUseWarnings: (
    key: string
  ) => readonly GlossaryFirstUseWarning[] | undefined;
  readonly setFirstUseWarnings: (
    key: string,
    value: readonly GlossaryFirstUseWarning[]
  ) => void;
  readonly hasInternalLinkCheck: (key: string) => boolean;
  readonly markInternalLinkCheck: (key: string) => void;
  readonly getLoreLinks: (key: string) => readonly string[] | undefined;
  readonly setLoreLinks: (key: string, value: readonly string[]) => void;
  readonly getPreparedCode: (key: string) =>
    | {
        readonly diagnostics: readonly Diagnostics[];
        readonly snippets: Map<string, CodeSnippet>;
      }
    | undefined;
  readonly setPreparedCode: (
    key: string,
    diagnostics: readonly Diagnostics[],
    snippets: ReadonlyMap<string, CodeSnippet>
  ) => void;
  readonly getWikiWarnings: (
    key: string
  ) => readonly WikiProseWarning[] | undefined;
  readonly setWikiWarnings: (
    key: string,
    value: readonly WikiProseWarning[]
  ) => void;
  readonly salt: string;
  readonly save: Effect.Effect<void, never, FileSystem.FileSystem | Path.Path>;
}

const saltRoots = [
  "apps/site/scripts",
  "apps/site/src",
  "apps/web/src/client/tube",
  "apps/web/src/features",
  "packages/capability/src",
  "packages/code-snippets/src",
  "packages/core/src",
  "packages/learn/src",
  "packages/lore/src",
  "packages/og/src",
];

const saltFiles = [
  "apps/site/package.json",
  "package.json",
  "packages/code-snippets/package.json",
  "packages/core/package.json",
  "packages/lore/package.json",
  "packages/og/package.json",
  "pnpm-lock.yaml",
  "scripts/oxlint-debt-ledger.config.ts",
  "scripts/oxlint-plugin-debt-ledger.ts",
];

const emptyStringArray: readonly string[] = [];

const listTsFiles = Effect.fnUntraced(function* listTsFiles(
  root: string,
  directory: string
): Effect.fn.Return<
  readonly string[],
  never,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const entries = yield* fs
    .readDirectory(path.join(root, directory))
    .pipe(Effect.orElseSucceed(() => emptyStringArray));

  const collected: string[] = [];

  for (const entry of entries.toSorted((left, right) =>
    left.localeCompare(right)
  )) {
    const relative = `${directory}/${entry}`;

    const info = yield* fs
      .stat(path.join(root, relative))
      .pipe(Effect.orElseSucceed(() => null));

    if (info?.type === "Directory") {
      collected.push(...(yield* listTsFiles(root, relative)));
    } else if (
      relative.endsWith(".ts") &&
      !relative.endsWith(".generated.ts")
    ) {
      collected.push(relative);
    }
  }

  return collected;
});

const computeSalt = Effect.fnUntraced(function* computeSalt(
  root: string,
  digest: (value: string) => string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const discovered = yield* Effect.forEach(
    saltRoots,
    (directory) => listTsFiles(root, directory),
    { concurrency: "unbounded" }
  );

  const files = [...new Set([...saltFiles, ...discovered.flat()])].toSorted(
    (left, right) => left.localeCompare(right)
  );

  const hashes = yield* Effect.forEach(
    files,
    (file) =>
      fs.readFileString(path.join(root, file)).pipe(
        Effect.map((content) => `${file}\0${digest(content)}`),
        Effect.orElseSucceed(() => `${file}\0missing`)
      ),
    { concurrency: 64 }
  );

  return digest(`content-gen-v2\0${process.version}\0${hashes.join("\n")}`);
});

const emptyPayload = (salt: string): CachePayload => ({
  agentPages: {},
  blocks: {},
  codeFences: {},
  codeSpans: {},
  compiledBodies: {},
  deriveAgent: {},
  fenceHighlights: {},
  firstUseWarnings: {},
  internalLinkChecks: {},
  loreLinks: {},
  salt,
  wikiWarnings: {},
});

const trackRecord = <V>(initial: Readonly<Record<string, V>>) => {
  const next: Record<string, V> = {};
  let dirty = false;

  return {
    dirty: () => dirty,
    get: (key: string): V | undefined => {
      if (Object.hasOwn(next, key)) {
        return next[key];
      }

      if (Object.hasOwn(initial, key)) {
        const value = initial[key];

        if (value !== undefined) {
          next[key] = value;
        }

        return value;
      }

      return undefined;
    },
    set: (key: string, value: V): void => {
      next[key] = value;
      dirty = true;
    },
    snapshot: () => next,
  };
};

const decodePreparedCode = ({
  diagnostics,
  snippets,
}: NonNullable<CachePayload["preparedCode"]>) => ({
  diagnostics,
  snippets: new Map(snippets),
});

export const openContentCache = Effect.fn("openContentCache")(
  function* openContentCache(root: string, digest: (value: string) => string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const salt = yield* computeSalt(root, digest);

    const cacheDir = path.join(
      root,
      "apps/site/node_modules/.cache/content-gen-v1"
    );

    const cachePath = path.join(cacheDir, "entries.json");

    const { payload: loaded, saltMismatch } = yield* fs
      .readFileString(cachePath)
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(CachePayloadSchema))
        ),
        Effect.map((payload) =>
          payload.salt === salt
            ? { payload, saltMismatch: false }
            : { payload: emptyPayload(salt), saltMismatch: true }
        ),
        Effect.orElseSucceed(() => ({
          payload: emptyPayload(salt),
          saltMismatch: true,
        }))
      );

    const agentPages = trackRecord(loaded.agentPages);
    const blocks = trackRecord(loaded.blocks);
    const codeFences = trackRecord(loaded.codeFences);
    const codeSpans = trackRecord(loaded.codeSpans);
    const compiledBodies = trackRecord(loaded.compiledBodies);
    const deriveAgent = trackRecord(loaded.deriveAgent);
    const fenceHighlights = trackRecord(loaded.fenceHighlights);
    const firstUseWarnings = trackRecord(loaded.firstUseWarnings);
    const internalLinkChecks = trackRecord(loaded.internalLinkChecks);
    const loreLinks = trackRecord(loaded.loreLinks);
    const wikiWarnings = trackRecord(loaded.wikiWarnings);

    let { debtLint, preparedCode } = loaded;
    let scalarDirty = saltMismatch;

    const save = Effect.gen(function* saveContentCache() {
      const anyDirty =
        scalarDirty ||
        agentPages.dirty() ||
        blocks.dirty() ||
        codeFences.dirty() ||
        codeSpans.dirty() ||
        compiledBodies.dirty() ||
        deriveAgent.dirty() ||
        fenceHighlights.dirty() ||
        firstUseWarnings.dirty() ||
        internalLinkChecks.dirty() ||
        loreLinks.dirty() ||
        wikiWarnings.dirty();

      if (!anyDirty) {
        return;
      }

      const payload: CachePayload = {
        agentPages: agentPages.snapshot(),
        blocks: blocks.snapshot(),
        codeFences: codeFences.snapshot(),
        codeSpans: codeSpans.snapshot(),
        compiledBodies: compiledBodies.snapshot(),
        debtLint,
        deriveAgent: deriveAgent.snapshot(),
        fenceHighlights: fenceHighlights.snapshot(),
        firstUseWarnings: firstUseWarnings.snapshot(),
        internalLinkChecks: internalLinkChecks.snapshot(),
        loreLinks: loreLinks.snapshot(),
        preparedCode,
        salt,
        wikiWarnings: wikiWarnings.snapshot(),
      };

      const encoded = yield* Schema.encodeEffect(
        Schema.fromJsonString(CachePayloadSchema)
      )(payload);

      yield* fs.makeDirectory(cacheDir, { recursive: true });
      yield* writeFileAtomically(cachePath, encoded);
    }).pipe(Effect.ignore);

    return {
      getAgentPage: agentPages.get,
      getBlocks: blocks.get,
      getCodeFences: codeFences.get,
      getCodeSpans: codeSpans.get,
      getCompiledBody: compiledBodies.get,
      getDebtLint: (key) =>
        debtLint?.key === key ? debtLint.value : undefined,
      getDeriveAgent: deriveAgent.get,
      getFenceHighlight: fenceHighlights.get,
      getFirstUseWarnings: firstUseWarnings.get,
      getLoreLinks: loreLinks.get,
      getPreparedCode: (key) =>
        preparedCode?.key === key
          ? decodePreparedCode(preparedCode)
          : undefined,
      getWikiWarnings: wikiWarnings.get,
      hasInternalLinkCheck: (key) => internalLinkChecks.get(key) === true,
      markInternalLinkCheck: (key) => {
        internalLinkChecks.set(key, true);
      },
      salt,
      save,
      setAgentPage: agentPages.set,
      setBlocks: blocks.set,
      setCodeFences: codeFences.set,
      setCodeSpans: codeSpans.set,
      setCompiledBody: compiledBodies.set,
      setDebtLint: (key, value) => {
        debtLint = { key, value };
        scalarDirty = true;
      },
      setDeriveAgent: deriveAgent.set,
      setFenceHighlight: fenceHighlights.set,
      setFirstUseWarnings: firstUseWarnings.set,
      setLoreLinks: loreLinks.set,
      setPreparedCode: (key, diagnostics, snippets) => {
        preparedCode = {
          diagnostics: [...diagnostics],
          key,
          snippets: [...snippets.entries()],
        };
        scalarDirty = true;
      },
      setWikiWarnings: wikiWarnings.set,
    } satisfies ContentCache;
  }
);
