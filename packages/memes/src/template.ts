import { DateTime, Effect, Option, Schema } from "effect";
import spdxIds from "spdx-license-ids/index.json" with { type: "json" };

const text = (maximum: number) =>
  Schema.String.check(Schema.isTrimmed(), Schema.isBetweenLength(1, maximum));

export const TemplateId = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
).pipe(Schema.brand("MemeTemplateId"));

const Fraction = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: 1 })
);

const PositiveFraction = Fraction.check(Schema.isGreaterThan(0));

export const CaptionZone = Schema.Struct({
  id: TemplateId,
  role: text(200),
  x: Fraction,
  y: Fraction,
  w: PositiveFraction,
  h: PositiveFraction,
  maxLines: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
  alignment: Schema.Literals(["left", "center", "right"]),
}).check(Schema.makeFilter(({ x, y, w, h }) => x + w <= 1 && y + h <= 1));

export const ImageSha = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u)
);

export const ImageMediaType = Schema.Literals([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

export const maxImageBytes = 8 * 1024 * 1024;

const Dimension = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 8192 })
);

export const TemplateImage = Schema.Struct({
  key: ImageSha,
  byteLength: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: maxImageBytes })
  ),
  width: Dimension,
  height: Dimension,
  sha256: ImageSha,
  mediaType: ImageMediaType,
}).check(Schema.makeFilter(({ key, sha256 }) => key === sha256));

const SourceUrl = text(500).check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value);

    return (
      url?.protocol === "https:" && url.username === "" && url.password === ""
    );
  })
);

const LegacySource = Schema.Struct({
  kind: Schema.Literals([
    "fixture",
    "original-frame",
    "original-photo",
    "illustration",
    "other",
  ]),
  originalUrl: SourceUrl,
  rightsHolder: text(160),
  licenseOrStance: text(300),
  hostingRisk: Schema.Literals(["low", "medium", "high"]),
  note: text(300),
});

const Caption = Schema.Struct({ zone: TemplateId, text: text(160) });

const Example = Schema.Struct({
  captions: Schema.Array(Caption).check(Schema.isBetweenLength(1, 6)),
  why: text(250),
});

const loreFields = {
  id: TemplateId,
  name: text(120),
  aliases: Schema.Array(text(120)).check(Schema.isMaxLength(8)),
  zones: Schema.Array(CaptionZone).check(Schema.isBetweenLength(1, 6)),
  grammar: text(700),
  rules: Schema.Array(text(250)).check(Schema.isBetweenLength(1, 5)),
  examples: Schema.Array(Example).check(Schema.isBetweenLength(1, 3)),
};

const consistentZones = Schema.makeFilter(
  ({
    zones,
    examples,
  }: {
    readonly zones: typeof loreFields.zones.Type;
    readonly examples: typeof loreFields.examples.Type;
  }) => {
    const ids = new Set(zones.map((zone) => zone.id));

    return (
      ids.size === zones.length &&
      examples.every(
        ({ captions }) =>
          captions.length === zones.length &&
          new Set(captions.map((caption) => caption.zone)).size ===
            zones.length &&
          captions.every((caption) => ids.has(caption.zone))
      )
    );
  }
);

const required = <S extends Schema.Top>(
  schema: S,
  field: string,
  fix: string
) =>
  schema.annotateKey({
    messageMissingKey: `Missing template field ${field}. Every template needs a rights record. Fix: ${fix}.`,
  });

const licences = new Set(["none-known", ...spdxIds]);

const ReviewDate = text(10).check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
  Schema.makeFilter((value) =>
    Option.exists(
      DateTime.make(value),
      (date) => DateTime.formatIsoDateUtc(date) === value
    )
  )
);

export const captionZoneOutsidePixels = (
  { zones }: { readonly zones: typeof loreFields.zones.Type },
  { width, height }: Pick<typeof TemplateImage.Type, "width" | "height">
) =>
  zones.find(({ x, y, w, h, maxLines }) => {
    const columns = Math.round((x + w) * width) - Math.round(x * width);
    const rows = Math.round((y + h) * height) - Math.round(y * height);

    return columns < 1 || rows < maxLines;
  });

export const TemplateLore = Schema.Struct({
  ...loreFields,
  rightsHolder: required(
    text(160),
    "rightsHolder",
    "identify the likely holder or record that it is unknown in `rightsHolder`"
  ),
  sourceUrl: required(
    SourceUrl,
    "sourceUrl",
    "set `sourceUrl` to the HTTPS origin or provenance reference"
  ),
  licence: required(
    Schema.String.check(
      Schema.makeFilter((value) => licences.has(value), {
        expected: "an SPDX licence identifier or none-known",
      })
    ),
    "licence",
    "set `licence` to an SPDX ID or `none-known`"
  ),
  permissionEvidence: required(
    Schema.NullOr(SourceUrl),
    "permissionEvidence",
    "set `permissionEvidence` to the written grant URL or `null`"
  ),
  rightsStatus: required(
    Schema.Literals(["cleared", "pending", "none"]),
    "rightsStatus",
    "record the review result in `rightsStatus`"
  ),
  reviewedAt: required(
    ReviewDate,
    "reviewedAt",
    "set `reviewedAt` to the review date in `YYYY-MM-DD`"
  ),
  takedownStatus: required(
    Schema.Literals(["none", "requested", "removed"]),
    "takedownStatus",
    "set `takedownStatus` to `none`, `requested`, or `removed`"
  ),
  exposure: Schema.Literals(["public", "token"]).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("token"))
  ),
}).check(consistentZones);

export const templateContent = ({
  name,
  aliases,
  zones,
  grammar,
  rules,
  examples,
}: typeof TemplateLore.Type) => ({
  name,
  aliases,
  zones,
  grammar,
  rules,
  examples,
});

export const ImageState = Schema.TaggedUnion({
  Pending: {},
  Available: { asset: TemplateImage },
});

export const Template = Schema.Struct({
  ...TemplateLore.fields,
  image: ImageState,
}).check(consistentZones);

export type MemeTemplate = typeof Template.Type;

export const imageSaveRefusal = ({
  image,
  takedownStatus,
  rightsStatus,
  exposure,
}: MemeTemplate) => {
  if (ImageState.guards.Pending(image)) {
    return null;
  }

  if (takedownStatus === "removed") {
    return "A removed template cannot reference an image. Removal must keep the image hidden. Fix: set `image._tag` to `Pending`.";
  }

  return rightsStatus === "cleared" || exposure === "token"
    ? null
    : "Cannot save a public image with uncleared rightsStatus. Public images need cleared rights. Fix: record clearance in `rightsStatus`, set `exposure` to `token`, or save without an image.";
};

export const LegacyTemplate = Schema.Struct({
  ...loreFields,
  image: TemplateImage,
  source: LegacySource,
  takedownStatus: Schema.optionalKey(Schema.Literal("removed")),
}).check(consistentZones);

const ReadableTemplate = Schema.Struct({
  ...Template.fields,
  reviewedAt: Schema.NullOr(ReviewDate),
}).check(consistentZones);

export const readableTemplate = (
  template: MemeTemplate | typeof LegacyTemplate.Type
): typeof ReadableTemplate.Type => {
  if (!("source" in template)) {
    return template;
  }

  const { source, image: _, takedownStatus = "none", ...lore } = template;

  return {
    ...lore,
    rightsHolder: source.rightsHolder,
    sourceUrl: source.originalUrl,
    licence: "none-known",
    permissionEvidence: null,
    rightsStatus: "pending",
    reviewedAt: null,
    takedownStatus,
    exposure: "token",
    image: ImageState.cases.Pending.make({}),
  };
};

export const TemplateSummary = Schema.Struct({
  id: TemplateId,
  name: Template.fields.name,
  aliases: Template.fields.aliases,
});

export const TemplatePage = Schema.Struct({
  entries: Schema.Array(TemplateSummary),
  next: Schema.NullOr(TemplateId),
});

export const TemplateDetail = Schema.Struct({
  template: ReadableTemplate,
  imageUrl: Schema.NullOr(Schema.String),
  imageRequiresToken: Schema.Boolean,
});
