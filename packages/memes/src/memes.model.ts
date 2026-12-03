import * as Domain from "@alchemy.run/domain";
import { Effect, Equal, Layer, Schema } from "effect";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { ImageVerifier } from "./image-verifier.ts";
import { ImageUnavailable } from "./image-verifier.ts";
import {
  captionZoneOutsidePixels,
  imageSaveRefusal,
  ImageState,
  LegacyTemplate,
  readableTemplate,
  Template,
  TemplateDetail,
  TemplateId,
  templateContent,
  TemplateLore,
  TemplatePage,
} from "./template.ts";
import type { MemeTemplate } from "./template.ts";

export const OperatorRequired = Domain.Rejection(
  "OperatorRequired",
  {},
  {
    httpApiStatus: 401,
    description: "Supply the meme catalog operator bearer token.",
  }
);

export { ImageUnavailable, ImageVerifier } from "./image-verifier.ts";

export class MemeOperatorToken extends RpcMiddleware.Service<
  MemeOperatorToken,
  { requires: ImageVerifier }
>()("Memes/OperatorToken", {
  error: Schema.Union([OperatorRequired, ImageUnavailable]),
}) {}

const CatalogId = Schema.Literal("catalog");

export const catalogId = CatalogId.make("catalog");

const catalogCapacity = 32;

const CatalogFull = Domain.Rejection(
  "CatalogFull",
  {},
  {
    description:
      "The initial catalog has no room for a new template. Update an existing template or migrate the catalog.",
  }
);

const StoredTemplate = Schema.Union([Template, LegacyTemplate]);

const TemplateSaved = Domain.Event("TemplateSaved", {
  template: StoredTemplate,
});

const TemplateImageRemoved = Domain.Event("TemplateImageRemoved", {
  id: TemplateId,
});

const TemplateNotFound = Domain.Rejection(
  "TemplateNotFound",
  { id: TemplateId },
  {
    httpApiStatus: 404,
    description:
      "No meme template has this slug. List or search for an existing template.",
  }
);

const ImageRightsRefused = Domain.Rejection(
  "ImageRightsRefused",
  { message: Schema.String },
  { httpApiStatus: 422 }
);

const SaveTemplate = Domain.Command(
  "SaveTemplate",
  {
    target: CatalogId,
    input: { template: Template },
    events: [TemplateSaved],
    rejects: [CatalogFull, ImageRightsRefused],
    middleware: [MemeOperatorToken],
  },
  { description: "Add or replace a meme template by slug." }
);

const CaptionZoneDoesNotFit = Domain.Rejection(
  "CaptionZoneDoesNotFit",
  { message: Schema.String },
  { httpApiStatus: 422 }
);

const SaveTemplateLore = Domain.Command(
  "SaveTemplateLore",
  {
    target: CatalogId,
    input: { lore: TemplateLore },
    events: [TemplateSaved],
    rejects: [CatalogFull, CaptionZoneDoesNotFit],
    middleware: [MemeOperatorToken],
  },
  {
    description:
      "Seed a lore-only template or edit lore without changing its existing image, rights, or takedown state.",
  }
);

const RemoveTemplateImage = Domain.Command(
  "RemoveTemplateImage",
  {
    target: CatalogId,
    input: { id: TemplateId },
    events: [TemplateImageRemoved],
    rejects: [TemplateNotFound],
    middleware: [MemeOperatorToken],
  },
  { description: "Record an image takedown and retain the template lore." }
);

const CatalogState = Schema.Array(StoredTemplate).check(
  Schema.isMaxLength(catalogCapacity)
);

const TemplateCatalog = Domain.Aggregate("TemplateCatalog", {
  id: CatalogId,
  state: CatalogState,
  initial: [],
  commands: [SaveTemplate, SaveTemplateLore, RemoveTemplateImage],
  decide: {
    SaveTemplate: (state, { template }) => {
      const existing = state.find(({ id }) => id === template.id);

      const refusal = imageSaveRefusal(template);

      if (refusal !== null) {
        return new ImageRightsRefused({ message: refusal });
      }

      if (
        existing?.takedownStatus === "removed" &&
        template.takedownStatus !== "removed"
      ) {
        return new ImageRightsRefused({
          message:
            "Cannot overwrite removed takedownStatus. A catalog save cannot undo a recorded takedown. Fix: keep `takedownStatus` set to `removed` and save lore only.",
        });
      }

      if (existing === undefined && state.length >= catalogCapacity) {
        return new CatalogFull();
      }

      return Equal.equals(existing, template)
        ? []
        : [new TemplateSaved({ template })];
    },
    SaveTemplateLore: (state, { lore }) => {
      const existing = state.find(({ id }) => id === lore.id);

      if (existing === undefined) {
        return state.length >= catalogCapacity
          ? new CatalogFull()
          : [
              new TemplateSaved({
                template: { ...lore, image: ImageState.cases.Pending.make({}) },
              }),
            ];
      }

      const template = { ...existing, ...templateContent(lore) };

      const asset =
        !("source" in existing) && ImageState.guards.Available(existing.image)
          ? existing.image.asset
          : null;

      const zone =
        asset === null ? undefined : captionZoneOutsidePixels(template, asset);

      if (zone !== undefined) {
        return new CaptionZoneDoesNotFit({
          message: `Caption zone ${zone.id} is too small for the retained image. The zone must have at least one pixel of width and one pixel row per declared line. Fix: enlarge the zone in the manifest.`,
        });
      }

      return Equal.equals(existing, template)
        ? []
        : [new TemplateSaved({ template })];
    },
    RemoveTemplateImage: (state, { id }) => {
      const template = state.find((entry) => entry.id === id);

      if (template === undefined) {
        return new TemplateNotFound({ id });
      }

      return template.takedownStatus === "removed"
        ? []
        : [new TemplateImageRemoved({ id })];
    },
  },
  evolve: {
    TemplateSaved: (state, { template }) =>
      [...state.filter(({ id }) => id !== template.id), template].toSorted(
        (a, b) => (a.id < b.id ? -1 : 1)
      ),
    TemplateImageRemoved: (state, { id }) =>
      state.map((template) => {
        if (template.id !== id) {
          return template;
        }

        return "source" in template
          ? { ...template, takedownStatus: "removed" }
          : {
              ...template,
              takedownStatus: "removed",
              image: ImageState.cases.Pending.make({}),
            };
      }),
  },
});

const pageSize = 16;

const After = Schema.optionalKey(TemplateId);

const page = (
  templates: typeof CatalogState.Type,
  after: typeof TemplateId.Type | undefined,
  matches: (template: Pick<MemeTemplate, "name" | "aliases">) => boolean
): typeof TemplatePage.Type => {
  const selected = templates.filter(
    (template) =>
      (after === undefined || template.id > after) && matches(template)
  );

  const entries = selected
    .slice(0, pageSize)
    .map(({ id, name, aliases }) => ({ id, name, aliases }));

  return {
    entries,
    next: selected.length > pageSize ? (entries.at(-1)?.id ?? null) : null,
  };
};

const ListTemplates = Domain.Query(
  "ListTemplates",
  {
    input: { after: After },
    success: TemplatePage,
  },
  {
    description:
      "List meme templates in slug order; pass next as after for another page.",
  }
);

const ListTemplatesLive = ListTemplates.toLayer(
  Effect.gen(function* listTemplates() {
    const catalog = yield* TemplateCatalog;

    return ({ after }) =>
      Effect.map(catalog.get(catalogId), (templates) =>
        page(templates, after, () => true)
      );
  })
);

const SearchTemplates = Domain.Query(
  "SearchTemplates",
  {
    input: {
      terms: Schema.String.check(
        Schema.isTrimmed(),
        Schema.isBetweenLength(1, 120)
      ),
      after: After,
    },
    success: TemplatePage,
  },
  {
    description:
      "Search meme template names and aliases by case-insensitive substring; pass next as after for another page.",
  }
);

const SearchTemplatesLive = SearchTemplates.toLayer(
  Effect.gen(function* searchTemplates() {
    const catalog = yield* TemplateCatalog;

    return ({ terms, after }) => {
      const query = terms.toLowerCase();

      return Effect.map(catalog.get(catalogId), (templates) =>
        page(templates, after, ({ name, aliases }) =>
          [name, ...aliases].some((value) =>
            value.toLowerCase().includes(query)
          )
        )
      );
    };
  })
);

const GetTemplate = Domain.Query(
  "GetTemplate",
  {
    input: { id: TemplateId },
    success: TemplateDetail,
    rejects: [TemplateNotFound],
  },
  {
    description:
      "Get meme lore, provenance, and the base image URL relative to this Worker’s origin.",
  }
);

const GetTemplateLive = GetTemplate.toLayer(
  Effect.gen(function* getTemplate() {
    const catalog = yield* TemplateCatalog;

    return Effect.fnUntraced(function* findTemplate({ id }) {
      const templates = yield* catalog.get(catalogId);
      const template = templates.find((entry) => entry.id === id);

      if (template === undefined) {
        return yield* new TemplateNotFound({ id });
      }

      const readable = readableTemplate(template);

      const available =
        readable.takedownStatus !== "removed" &&
        ImageState.guards.Available(readable.image);

      return {
        template: readable,
        imageUrl: available ? `/img/${id}` : null,
        imageRequiresToken: available && readable.exposure === "token",
      };
    });
  })
);

const Memes = Domain.Model(
  "Memes",
  {
    aggregates: [TemplateCatalog],
    queries: [ListTemplates, SearchTemplates, GetTemplate],
  },
  { description: "Meme template lore and references to immutable base images." }
);

export const MemesModelLive = Memes.layer(
  Layer.mergeAll(ListTemplatesLive, SearchTemplatesLive, GetTemplateLive)
);

export const MemesReadApi = Domain.Api("MemesReadApi", {
  model: Memes,
  commands: [],
  views: [],
  streams: [],
  queries: ["ListTemplates", "SearchTemplates", "GetTemplate"],
});

export const MemesOperatorApi = Domain.Api("MemesOperatorApi", {
  model: Memes,
  commands: ["SaveTemplate", "SaveTemplateLore", "RemoveTemplateImage"],
  views: [],
  streams: [],
  queries: [],
});
