import * as Schema from "effect/Schema";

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

export const TemplateSource = Schema.Struct({
  kind: Schema.Literals([
    "fixture",
    "original-frame",
    "original-photo",
    "illustration",
    "other",
  ]),
  originalUrl: text(500).check(
    Schema.makeFilter((value) => {
      const url = URL.parse(value);

      return (
        url?.protocol === "https:" && url.username === "" && url.password === ""
      );
    })
  ),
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

export const Template = Schema.Struct({
  id: TemplateId,
  name: text(120),
  aliases: Schema.Array(text(120)).check(Schema.isMaxLength(8)),
  image: TemplateImage,
  zones: Schema.Array(CaptionZone).check(Schema.isBetweenLength(1, 6)),
  grammar: text(700),
  rules: Schema.Array(text(250)).check(Schema.isBetweenLength(1, 5)),
  examples: Schema.Array(Example).check(Schema.isBetweenLength(1, 3)),
  source: TemplateSource,
}).check(
  Schema.makeFilter(({ zones, examples }) => {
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
  })
);

export type MemeTemplate = typeof Template.Type;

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
  template: Template,
  imageUrl: Schema.String,
});
