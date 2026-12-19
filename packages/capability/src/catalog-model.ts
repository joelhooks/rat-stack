import { Option, Schema } from "effect";
import type { JsonSchema } from "effect";
import { Tool } from "effect/ai";

import type { AuthorizationSpec } from "./authorize.js";
import { failureSchemaOf } from "./contract.js";
import type { Annotations, AnyCapability } from "./contract.js";
import { guideMetadata } from "./guide-metadata.js";
import type { GuideMetadata } from "./guide-metadata.js";
import { inputJsonSchemaOf } from "./input-json-schema.js";

export interface CatalogEntry {
  readonly name: string;
  readonly description: string;
  readonly annotations: Annotations;
  readonly needsApproval: boolean;
  readonly authorization?: AuthorizationSpec;
  readonly input: JsonSchema.JsonSchema;
  readonly output: JsonSchema.JsonSchema;
  readonly failure: JsonSchema.JsonSchema;
  readonly guide?: typeof GuideMetadata.Type;
}

export interface Catalog {
  readonly version: "1";
  readonly capabilities: readonly CatalogEntry[];
}

export const catalogEntryOf = (
  contract: AnyCapability["contract"],
  name: string
): CatalogEntry => {
  const input = inputJsonSchemaOf(contract.input);

  const entry = {
    annotations: contract.annotations,
    description: contract.description,
    failure: Tool.getJsonSchemaFromSchema(failureSchemaOf(contract)),
    guide: guideMetadata(contract, input),
    input,
    name,
    needsApproval: contract.needsApproval,
    output: Tool.getJsonSchemaFromSchema(contract.output),
  };

  return contract.authorization === undefined
    ? entry
    : { ...entry, authorization: contract.authorization };
};

export const toCatalog = (capabilities: readonly AnyCapability[]): Catalog => ({
  capabilities: capabilities.map(({ contract }) =>
    catalogEntryOf(contract, contract.name)
  ),
  version: "1",
});

type JsonLiteral = string | number | boolean | null;

export interface JsonSchemaNode {
  readonly $defs?: Readonly<Record<string, JsonSchemaNode>>;
  readonly $ref?: string;
  readonly anyOf?: readonly JsonSchemaNode[];
  readonly const?: JsonLiteral;
  readonly description?: string;
  readonly enum?: readonly JsonLiteral[];
  readonly items?: JsonSchemaNode;
  readonly not?: JsonSchemaNode;
  readonly oneOf?: readonly JsonSchemaNode[];
  readonly properties?: Readonly<Record<string, JsonSchemaNode>>;
  readonly required?: readonly string[];
  readonly type?: string | readonly string[];
}

const JsonLiteralSchema = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
]);

const JsonSchemaNodeSchema: Schema.Codec<JsonSchemaNode> = Schema.Struct({
  $defs: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.suspend(() => JsonSchemaNodeSchema)
    )
  ),
  $ref: Schema.optionalKey(Schema.String),
  anyOf: Schema.optionalKey(
    Schema.Array(Schema.suspend(() => JsonSchemaNodeSchema))
  ),
  const: Schema.optionalKey(JsonLiteralSchema),
  description: Schema.optionalKey(Schema.String),
  enum: Schema.optionalKey(Schema.Array(JsonLiteralSchema)),
  items: Schema.optionalKey(Schema.suspend(() => JsonSchemaNodeSchema)),
  not: Schema.optionalKey(Schema.suspend(() => JsonSchemaNodeSchema)),
  oneOf: Schema.optionalKey(
    Schema.Array(Schema.suspend(() => JsonSchemaNodeSchema))
  ),
  properties: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.suspend(() => JsonSchemaNodeSchema)
    )
  ),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
  type: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
});

export const parseNode = Schema.decodeUnknownOption(JsonSchemaNodeSchema);

const quoteKey = (key: string): string =>
  /^[A-Za-z_$][\w$]*$/u.test(key) ? key : JSON.stringify(key);

const literal = (value: JsonLiteral): string =>
  value === null ? "null" : JSON.stringify(value);

const refName = (ref: string | undefined): string | undefined =>
  ref?.startsWith("#/$defs/") === true
    ? ref.slice("#/$defs/".length)
    : undefined;

const objectType = (node: JsonSchemaNode): string => {
  const required = new Set(node.required);

  const members = Object.entries(node.properties ?? {}).map(([key, value]) => {
    const optional = required.has(key) ? "" : "?";

    const description =
      value.description === undefined ? "" : `/** ${value.description} */ `;

    // oxlint-disable-next-line no-use-before-define -- printNode and the object/primitive printers are mutually recursive.
    return `${description}readonly ${quoteKey(key)}${optional}: ${printNode(value)}`;
  });

  return members.length === 0 ? "{}" : `{ ${members.join("; ")} }`;
};

const primitive = (type: string, node: JsonSchemaNode): string => {
  switch (type) {
    case "string": {
      return node.enum === undefined
        ? "string"
        : node.enum.map(literal).join(" | ");
    }

    case "number":
    case "integer": {
      return "number";
    }

    case "boolean": {
      return "boolean";
    }

    case "null": {
      return "null";
    }

    case "array": {
      return node.items === undefined
        ? "ReadonlyArray<unknown>"
        : // oxlint-disable-next-line no-use-before-define -- printNode and the array printer are mutually recursive.
          `ReadonlyArray<${printNode(node.items)}>`;
    }

    case "object": {
      return objectType(node);
    }

    default: {
      return "unknown";
    }
  }
};

const union = (members: readonly string[]): string =>
  [...new Set(members)].join(" | ");

const printNode = (node: JsonSchemaNode): string => {
  const ref = refName(node.$ref);

  if (ref !== undefined) {
    return ref;
  }

  if (node.const !== undefined) {
    return literal(node.const);
  }

  if (node.not !== undefined && Object.keys(node.not).length === 0) {
    return "never";
  }

  const variants = node.anyOf ?? node.oneOf;

  if (variants !== undefined) {
    return union(variants.map(printNode));
  }

  const types = [node.type ?? []].flat();

  if (types.length > 0) {
    return union(types.map((member) => primitive(member, node)));
  }

  if (node.enum !== undefined) {
    return node.enum.map(literal).join(" | ");
  }

  return "unknown";
};

export const typeOf = (schema: JsonSchema.JsonSchema): string =>
  Option.match(parseNode(schema), {
    onNone: () => "unknown",
    onSome: printNode,
  });

const definitions = (
  schema: JsonSchema.JsonSchema
): readonly (readonly [string, JsonSchemaNode])[] =>
  Option.match(parseNode(schema), {
    onNone: () => [],
    onSome: (node) => Object.entries(node.$defs ?? {}),
  });

const docComment = (lines: readonly string[]): string =>
  ["/**", ...lines.map((line) => ` * ${line}`), " */"].join("\n");

const docsOf = (entry: CatalogEntry): string => {
  const notes = [entry.description];

  if (entry.annotations.readOnly) {
    notes.push("Read-only.");
  }

  if (entry.annotations.destructive) {
    notes.push("Destructive: may irreversibly change state.");
  }

  if (entry.needsApproval) {
    notes.push("Needs approval before it runs.");
  }

  const failure = typeOf(entry.failure);

  if (failure !== "never") {
    notes.push(`@throws ${failure}`);
  }

  return docComment(notes);
};

export const signatureOf = (entry: CatalogEntry): string =>
  `${docsOf(entry)}\nreadonly ${quoteKey(entry.name)}: (input: ${typeOf(entry.input)}) => Promise<${typeOf(entry.output)}>;`;

const pathMembers = (entries: readonly CatalogEntry[], prefix = ""): string => {
  const parts = new Set(
    entries.map(({ name }) => name.slice(prefix.length).split(".")[0] ?? "")
  );

  return [...parts]
    .map((part) => {
      const path = prefix + part;
      const leaf = entries.find((entry) => entry.name === path);

      const children = entries.filter((entry) =>
        entry.name.startsWith(`${path}.`)
      );

      if (leaf !== undefined && children.length === 0) {
        return signatureOf({ ...leaf, name: part });
      }

      const call =
        leaf === undefined
          ? ""
          : `${docsOf(leaf)}\n(input: ${typeOf(leaf.input)}): Promise<${typeOf(leaf.output)}>;`;

      return `readonly ${quoteKey(part)}: {\n${call}\n${pathMembers(children, `${path}.`)}\n};`;
    })
    .join("\n");
};

const keyList = (node: JsonSchemaNode): string => {
  const required = new Set(node.required);

  const keys = Object.keys(node.properties ?? {}).map(
    (key) => `${quoteKey(key)}${required.has(key) ? "" : "?"}`
  );

  return keys.length === 0 ? "{}" : `{ ${keys.join(", ")} }`;
};

const maxReferenceDepth = 3;

const compactTypeOf = (
  node: JsonSchemaNode,
  defs: Readonly<Record<string, JsonSchemaNode>>,
  depth = 0
): string => {
  const ref = refName(node.$ref);

  if (ref !== undefined) {
    const target = defs[ref];

    return target === undefined || depth >= maxReferenceDepth
      ? ref
      : compactTypeOf(target, defs, depth + 1);
  }

  const variants = node.anyOf ?? node.oneOf;

  if (variants !== undefined) {
    return union(
      variants.map((variant) => compactTypeOf(variant, defs, depth))
    );
  }

  if (node.properties !== undefined || node.type === "object") {
    return keyList(node);
  }

  if (node.type === "array") {
    return `${node.items === undefined ? "unknown" : compactTypeOf(node.items, defs, depth)}[]`;
  }

  return printNode(node);
};

export const signatureLineOf = (entry: CatalogEntry): string =>
  Option.match(Option.all([parseNode(entry.input), parseNode(entry.output)]), {
    onNone: () => `tools.${entry.name}(input)`,
    onSome: ([input, output]) =>
      `tools.${entry.name}(${compactTypeOf(input, input.$defs ?? {})}) → ${compactTypeOf(output, output.$defs ?? {})}`,
  });

export const toSignatureLines = (catalog: Catalog): string =>
  catalog.capabilities.map(signatureLineOf).join("\n");

export const toTypeScript = (
  catalog: Catalog,
  paths: readonly CatalogEntry[] = []
): string => {
  const named = new Map<string, JsonSchemaNode>();

  for (const entry of [...catalog.capabilities, ...paths]) {
    for (const [name, schema] of [
      ...definitions(entry.input),
      ...definitions(entry.output),
      ...definitions(entry.failure),
    ]) {
      named.set(name, schema);
    }
  }

  const aliases = [...named].map(
    ([name, node]) => `type ${name} = ${printNode(node)};`
  );

  const members = catalog.capabilities.map((entry) =>
    signatureOf(entry)
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n")
  );

  if (paths.length > 0) {
    members.push(pathMembers(paths));
    aliases.push("declare const input: unknown;");
  }

  return [...aliases, "declare const tools: {", ...members, "};", ""].join(
    "\n"
  );
};

export const namespaceOf = (name: string): string =>
  name.includes(".") ? (name.split(".")[0] ?? "tools") : "tools";

const decodeBudget = Schema.decodeSync(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
);

export const discoverCatalog = (catalog: Catalog, budget = 2000) => {
  const checkedBudget = decodeBudget(budget);

  const groups = new Map<string, CatalogEntry[]>();

  for (const entry of catalog.capabilities) {
    const namespace = namespaceOf(entry.name);
    const group = groups.get(namespace) ?? [];
    group.push(entry);
    groups.set(namespace, group);
  }

  const namespaces = [...groups].toSorted(([a], [b]) => a.localeCompare(b));

  const selections = namespaces.map(([namespace, entries]) => ({
    entries,
    namespace,
    queue: entries
      .map((entry) => ({
        cost: toTypeScript({ capabilities: [entry], version: "1" }).length / 4,
        entry,
      }))
      .toSorted(
        (a, b) => a.cost - b.cost || a.entry.name.localeCompare(b.entry.name)
      ),
    shown: new Array<CatalogEntry>(),
  }));

  let used = 0;
  let active = selections;

  while (active.length > 0) {
    const nextRound: typeof active = [];

    for (const selection of active) {
      const next = selection.queue.shift();

      if (next === undefined || used + next.cost > checkedBudget) {
        continue;
      }

      used += next.cost;
      selection.shown.push(next.entry);
      nextRound.push(selection);
    }

    active = nextRound;
  }

  const selected = selections.flatMap((selection) => selection.shown);
  const complete = selected.length === catalog.capabilities.length;

  const status = complete
    ? `COMPLETE list (${selected.length} tools)`
    : `PARTIAL (${selected.length} of ${catalog.capabilities.length} shown)`;

  const summaries = selections.map(
    ({ entries, namespace, shown }) =>
      `${namespace}: ${shown.length === entries.length ? "COMPLETE" : "PARTIAL"} (${shown.length} of ${entries.length} shown)`
  );

  return {
    complete,
    declarations:
      selected.length === 0
        ? ""
        : toTypeScript({ capabilities: selected, version: "1" }),
    selected,
    summary: [status, ...summaries].join("\n"),
    used,
  };
};
