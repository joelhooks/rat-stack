import { Match, Predicate, Schema, SchemaIssue, Struct } from "effect";

const fields = {
  creator_slug:
    "Use up to 63 lowercase letters, digits or hyphens, starting with a letter.",
  published_at: "Use a valid UTC timestamp with milliseconds and a final Z.",
  source: "Choose blog, youtube, github or npm.",
  title: "Use a nonempty title of at most 220 characters.",
  url: "Use a canonical public HTTPS URL of at most 2048 characters without credentials, ports or fragments.",
  section: "Choose lead, pick or shipping.",
  headline: "Use a nonempty headline of at most 105 characters.",
  take: "Use a nonempty take of at most 380 characters.",
  notes: "Use text of at most 300,000 characters, or an empty string.",
  passage: "Use a nonempty passage of at most 1200 characters.",
  document: "Provide a valid JSON array of records.",
  record: "Provide an object with the required fields.",
  "extra field": "Remove fields outside this document’s schema.",
};

export const rules = {
  line: "Use one trimmed line without control or invisible formatting characters.",
  hype: "Replace promotional hype with a concrete change.",
  contact: "Remove links and email addresses from the copy.",
  path: "Remove local file paths.",
  host: "Remove internal hostnames and local network addresses.",
  assignment: "Remove credential assignments.",
  lead: "Start with exactly one lead.",
  picks: "Place four to six picks between the lead and the shipping notes.",
  shipping: "End with one or more shipping notes.",
  leadTake: "Write two or three complete sentences for the lead.",
  pickTake: "Use at most one sentence and 160 characters for a pick.",
  shippingTake:
    "Use at most one sentence and 100 characters for a shipping note.",
  shortlist: "Include at most 15 rows.",
  missing: "Supply this required field.",
};

const Field = Schema.Literals(Struct.keys(fields));

const isField = Schema.is(Field);

const allowed = new Set([...Object.values(rules), fields["extra field"]]);

export const inputFields = {
  row: Schema.optionalKey(Schema.Int),
  field: Field,
  rule: Schema.String,
};

export const explain = (
  document: string,
  problem: {
    readonly row?: number;
    readonly field: string;
    readonly rule: string;
  }
) =>
  problem.row === undefined
    ? `${document}. ${problem.rule}`
    : `${document} row ${problem.row}, ${problem.field}. ${problem.rule}`;

const describe = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (leaf) =>
    Match.value(leaf).pipe(
      Match.tag("MissingKey", () => rules.missing),
      Match.tag("UnexpectedKey", () => fields["extra field"]),
      Match.orElse(SchemaIssue.defaultLeafHook)
    ),
});

export const inputProblem = ({ issue }: Schema.SchemaError) => {
  const [first] = describe(issue).issues;
  const [index, key] = first?.path ?? [];
  const message = first?.message ?? "";

  if (!Predicate.isNumber(index)) {
    return {
      field: "document",
      rule: allowed.has(message) ? message : fields.document,
    } as const;
  }

  if (key === undefined) {
    return { row: index + 1, field: "record", rule: fields.record } as const;
  }

  const field: typeof Field.Type = isField(key) ? key : "extra field";

  return {
    row: index + 1,
    field,
    rule: allowed.has(message) ? message : fields[field],
  };
};

export const strictInput = {
  onExcessProperty: "error",
  reportInput: false,
} as const;
