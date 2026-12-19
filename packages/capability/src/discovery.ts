import { Effect, Option, Predicate, Schema } from "effect";
import { Hex } from "effect/encoding";

import {
  namespaceOf,
  parseNode,
  signatureLineOf,
  toTypeScript,
} from "./catalog-model.js";
import type { Catalog, CatalogEntry } from "./catalog-model.js";
import type { rankCatalog } from "./catalog-search.js";
import { defineContract } from "./contract.js";
import { GuideMetadata } from "./guide-metadata.js";
import { implement } from "./implement.js";

const flags = Schema.Struct({
  destructive: Schema.Boolean,
  idempotent: Schema.Boolean,
  needsApproval: Schema.Boolean,
  readOnly: Schema.Boolean,
});

const summary = {
  path: Schema.String,
  summary: Schema.String,
  flags,
  estTokens: Schema.Natural,
};

const detail = Schema.Struct({
  ...summary,
  declaration: Schema.String,
  example: Schema.String,
  guide: Schema.optionalKey(GuideMetadata),
  failures: Schema.Array(
    Schema.Struct({ tag: Schema.String, meaning: Schema.String })
  ),
});

const hit = Schema.Struct({
  ...summary,
  signature: Schema.optionalKey(Schema.String),
});

const group = Schema.Struct({
  id: Schema.String,
  purpose: Schema.String,
  toolCount: Schema.Natural,
  samples: Schema.Array(Schema.String),
});

const paging = {
  next: Schema.NullOr(Schema.Natural),
  remaining: Schema.Natural,
  total: Schema.Natural,
};

const discoveryPage = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("index"),
    namespaces: Schema.Array(group),
    ...paging,
  }),
  Schema.Struct({
    mode: Schema.Literal("ranked"),
    hits: Schema.Array(hit),
    inline: Schema.optionalKey(detail),
    omitted: Schema.Struct({ hits: Schema.Natural }),
    ...paging,
  }),
]);

const namespace = Schema.optionalKey(
  Schema.String.check(Schema.isMaxLength(100))
);

const searchInput = Schema.Struct({
  query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  namespace,
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))
  ),
  offset: Schema.optionalKey(Schema.Natural),
  budgetTokens: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 128, maximum: 16_000 }))
  ),
});

const annotations = { readOnly: true, idempotent: true };

const tokens = (text: string) => Math.ceil(text.length / 4);

const declarationsOf = (entries: readonly CatalogEntry[]) =>
  toTypeScript({ version: "1", capabilities: [] }, entries);

const estimates = new WeakMap<CatalogEntry, number>();

const estimate = (entry: CatalogEntry) => {
  const known = estimates.get(entry);

  if (known !== undefined) {
    return known;
  }

  const size = tokens(declarationsOf([entry]));
  estimates.set(entry, size);

  return size;
};

const summarize = (entry: CatalogEntry) => ({
  path: entry.name,
  summary: entry.description,
  flags: {
    readOnly: entry.annotations.readOnly,
    idempotent: entry.annotations.idempotent,
    destructive: entry.annotations.destructive,
    needsApproval: entry.needsApproval,
  },
  estTokens: estimate(entry),
});

const describe = (entry: CatalogEntry) => {
  const failure = Option.getOrUndefined(parseNode(entry.failure));
  const definitions = Object.values(failure?.$defs ?? {});

  const failures = [...definitions, failure, ...(failure?.anyOf ?? [])].flatMap(
    (node) => {
      const tag =
        node?.properties?._tag?.enum?.[0] ?? node?.properties?._tag?.const;

      return Predicate.isString(tag)
        ? [
            {
              tag,
              meaning:
                node?.description ??
                tag.replaceAll(
                  /(?<lower>[a-z])(?<upper>[A-Z])/gu,
                  "$<lower> $<upper>"
                ),
            },
          ]
        : [];
    }
  );

  const result = {
    ...summarize(entry),
    declaration: declarationsOf([entry]),
    example: `return await tools${entry.name
      .split(".")
      .map((part) =>
        /^[$A-Z_a-z][$\w]*$/u.test(part)
          ? `.${part}`
          : `[${JSON.stringify(part)}]`
      )
      .join("")}(input);`,
    failures,
  };

  return entry.guide === undefined ? result : { ...result, guide: entry.guide };
};

const pageOf = (total: number, start: number, count: number) => {
  const remaining = Math.max(0, total - start - count);

  return {
    total,
    remaining,
    next: remaining > 0 && count > 0 ? start + count : null,
  };
};

const indexOf = (
  entries: readonly CatalogEntry[],
  start: number,
  limit: number,
  bytes: number,
  purposes: ReadonlyMap<string, string>
) => {
  const groups = new Map<string, CatalogEntry[]>();

  for (const entry of entries) {
    const id = namespaceOf(entry.name);
    const members = groups.get(id) ?? [];
    members.push(entry);
    groups.set(id, members);
  }

  const namespaces: (typeof group.Type)[] = [];

  const page = () => ({
    mode: "index" as const,
    namespaces,
    ...pageOf(groups.size, start, namespaces.length),
  });

  let used = 0;

  for (const [id, members] of [...groups]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .slice(start, start + limit)) {
    const samples = members.slice(0, 3).map((entry) => entry.name);

    const row = {
      id,
      toolCount: members.length,
      samples,
      purpose: purposes.get(id) ?? `Calls under ${id}.`,
    };

    namespaces.push(row);
    const size = JSON.stringify(row).length + (namespaces.length === 1 ? 0 : 1);

    if (
      used + size + JSON.stringify({ ...page(), namespaces: [] }).length >
      bytes
    ) {
      namespaces.pop();

      if (namespaces.length === 0) {
        namespaces.push({ ...row, purpose: "", samples: [] });
      }

      break;
    }

    used += size;
  }

  return page();
};

const inNamespace = (catalog: Catalog, id: string | undefined) =>
  catalog.capabilities.filter(
    (entry) => id === undefined || namespaceOf(entry.name) === id
  );

const clipSummary = (description: string, room: number) => {
  let spare = room;
  let text = "";

  for (const point of description) {
    const cost = JSON.stringify(point).length - 2;

    if (cost > spare || text.length + point.length > 100) {
      break;
    }

    text += point;
    spare -= cost;
  }

  return text;
};

const discover = (
  rank: typeof rankCatalog,
  catalog: Catalog,
  purposes: ReadonlyMap<string, string>,
  {
    query = "",
    namespace: id,
    limit = 10,
    offset = 0,
    budgetTokens = 2000,
  }: typeof searchInput.Type
): typeof discoveryPage.Type => {
  const entries = inNamespace(catalog, id);
  const term = query.trim().replace(/^tools\./u, "");
  const bytes = budgetTokens * 4;

  if ((term === "" && id === undefined) || term === "*") {
    return indexOf(entries, offset, limit, bytes, purposes);
  }

  const scoped = entries.filter((entry) => namespaceOf(entry.name) === term);

  const matches = entries.filter(
    (entry) => entry.name.slice(entry.name.indexOf(".") + 1) === term
  );

  const exact =
    entries.find((entry) => entry.name === term) ??
    (matches.length === 1 ? matches[0] : undefined);

  const all = rank(
    { version: "1", capabilities: scoped.length > 0 ? scoped : entries },
    scoped.length > 0 ? "" : term,
    entries.length
  );

  const hits: (typeof hit.Type)[] = [];

  const ranked = () => ({
    mode: "ranked" as const,
    hits,
    ...pageOf(all.length, offset, hits.length),
    omitted: {
      hits: Math.max(0, Math.min(limit, all.length - offset) - hits.length),
    },
  });

  let used = 0;

  for (const { entry } of all.slice(offset, offset + limit)) {
    const info = summarize(entry);
    const row = { ...info, signature: signatureLineOf(entry) };
    hits.push(row);
    const size = JSON.stringify(row).length + (hits.length === 1 ? 0 : 1);

    if (
      used + size + JSON.stringify({ ...ranked(), hits: [] }).length >
      bytes
    ) {
      hits.pop();

      if (hits.length === 0) {
        const clipped = { ...info, summary: "" };
        hits.push(clipped);
        const spare = bytes - JSON.stringify(ranked()).length;

        clipped.summary = clipSummary(info.summary, spare);
      }

      break;
    }

    used += size;
  }

  const page = ranked();

  if (exact !== undefined && hits[0]?.path === exact.name) {
    const full = { ...page, inline: describe(exact) };

    if (JSON.stringify(full).length <= bytes) {
      return full;
    }
  }

  return page;
};

export const projectDiscovery = (
  catalog: Catalog,
  purposes: ReadonlyMap<string, string> = new Map(),
  readCatalog = Effect.succeed(catalog)
) => {
  const discoveryContract = defineContract("codemode.search", {
    annotations,
    description:
      "Find callable paths. Omit query for namespaces, or use an exact path to see its declaration. Continue at next.",
    failure: Schema.Never,
    http: { method: "POST", path: "/codemode.search" },
    input: searchInput,
    output: discoveryPage,
  });

  const describeContract = defineContract("codemode.describe", {
    annotations,
    description:
      "Look up exact tool paths, including their types, example calls and declared failures.",
    failure: Schema.Never,
    http: { method: "POST", path: "/codemode.describe" },
    input: Schema.Struct({
      paths: Schema.Array(
        Schema.String.check(Schema.isBetweenLength(1, 160))
      ).check(Schema.isBetweenLength(1, 16)),
    }),
    output: Schema.Struct({
      tools: Schema.Array(
        Schema.Union([
          detail,
          Schema.Struct({
            path: Schema.String,
            error: Schema.Literal("unknown_tool"),
          }),
        ])
      ),
    }),
  });

  const typesContract = defineContract("codemode.types", {
    annotations,
    description:
      "Get TypeScript declarations for all available tools or just one namespace.",
    failure: Schema.Never,
    http: { method: "GET", path: "/codemode.types" },
    input: Schema.Struct({ namespace }),
    output: Schema.Struct({
      digest: Schema.String,
      declarations: Schema.String,
      estTokens: Schema.Natural,
    }),
  });

  const search = implement(
    discoveryContract,
    Effect.fn("CodeMode.search")(function* search(input) {
      const loaded = import("./catalog-search.js");

      const runtime = yield* Effect.promise(
        loaded.finally.bind(loaded, undefined)
      );

      return discover(runtime.rankCatalog, yield* readCatalog, purposes, input);
    })
  );

  const details = implement(
    describeContract,
    Effect.fn("CodeMode.describe")(function* details({ paths }) {
      const { capabilities } = yield* readCatalog;

      const tools = paths.map((path) => {
        const entry = capabilities.find((item) => item.name === path);

        return entry === undefined
          ? { path, error: "unknown_tool" as const }
          : describe(entry);
      });

      return yield* Effect.succeed({ tools });
    })
  );

  const types = implement(
    typesContract,
    Effect.fn("CodeMode.types")(function* types({ namespace: id }) {
      const declarations = declarationsOf(inNamespace(yield* readCatalog, id));
      const bytes = new TextEncoder().encode(declarations);

      const hash = yield* Effect.promise(() =>
        crypto.subtle.digest("SHA-256", bytes)
      );

      return {
        declarations,
        digest: Hex.encode(new Uint8Array(hash)),
        estTokens: tokens(declarations),
      };
    })
  );

  return {
    search,
    details,
    types,
    capabilities: [search, details, types] as const,
  };
};
