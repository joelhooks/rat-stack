import { Effect, Option, Schema } from "effect";

import { NewsItemSchema, singleLine } from "./snapshot.js";
import type { Story } from "./snapshot.js";

const boilerplate =
  /\b(?:exciting|game[ -]?changing|delve\w*|elevat\w+|seamless\w*|revolutionary|groundbreaking|cutting[ -]edge|supercharg\w+|best[ -]in[ -]class)\b/iu;

const privateText =
  /(?:[<>@]|:\/\/|\/(?:home|Users|private)\/|\b(?:localhost|internal|confidential|private|intranet|customer|password|credentials?)\b)/iu;

const copy = singleLine.check(
  Schema.makeFilter(
    (value) => !boilerplate.test(value) && !privateText.test(value)
  )
);

export const entryFields = {
  url: NewsItemSchema.fields.url,
  section: Schema.Literals(["lead", "pick", "shipping"]),
  headline: copy.check(Schema.isMaxLength(105)),
  take: copy.check(Schema.isMaxLength(380)),
};

const Entry = Schema.Struct(entryFields).check(
  Schema.makeFilter(({ section, take }) => {
    const sentences = take.match(/[.!?]+[”"’']?(?=\s|$)/gu)?.length ?? 0;

    if (section === "lead") {
      return sentences >= 2 && sentences <= 3 && /[.!?][”"’']?$/u.test(take);
    }

    return sentences <= 1 && take.length <= (section === "pick" ? 160 : 100);
  })
);

export type EditionEntry = typeof Entry.Type;

export const EditionSchema = Schema.Array(Entry).check(
  Schema.makeFilter((rows) => {
    const notes = rows.findIndex(({ section }) => section === "shipping");
    const picks = rows.slice(1, notes);

    return (
      rows[0]?.section === "lead" &&
      notes > 0 &&
      picks.length >= 4 &&
      picks.length <= 6 &&
      picks.every(({ section }) => section === "pick") &&
      rows.slice(notes).every(({ section }) => section === "shipping")
    );
  })
);

export class InvalidEdition extends Schema.TaggedError<
  InvalidEdition,
  { readonly brand: unique symbol }
>()("InvalidEdition", {
  reason: Schema.Literals(["format", "selection", "evidence"]),
}) {
  override get message() {
    return {
      format:
        "Expected one lead, four to six picks and shipping notes with short original copy.",
      selection:
        "Choose distinct approved stories and only the latest release of each shipping project.",
      evidence:
        "Check the reading list and provide a matching source passage for every take.",
    }[this.reason];
  }
}

export interface Selection {
  readonly story: Story;
  readonly entry: EditionEntry;
}

export interface Edition {
  readonly lead: Selection;
  readonly picks: readonly Selection[];
  readonly shipping: readonly Selection[];
}

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(EditionSchema),
  { onExcessProperty: "error" }
);

export const readEdition = Effect.fn("CreatorNews.readEdition")(
  function* readEdition(text: string, stories: readonly Story[]) {
    const rows = decode(text);

    if (Option.isNone(rows)) {
      return yield* new InvalidEdition({ reason: "format" });
    }

    const byUrl = new Map<string, Story>();
    const newest = new Map<string, Story>();

    for (const story of stories) {
      for (const link of story.links) {
        byUrl.set(link.url, story);
      }

      const { project } = story.source;

      if (
        story.kind === "Releases" &&
        project !== undefined &&
        !newest.has(project)
      ) {
        newest.set(project, story);
      }
    }

    const seen = new Set<Story>();
    const picks: Selection[] = [];
    const shipping: Selection[] = [];
    let lead: Selection | undefined;

    for (const entry of rows.value) {
      const story = byUrl.get(entry.url);

      if (!story || seen.has(story)) {
        return yield* new InvalidEdition({ reason: "selection" });
      }

      seen.add(story);

      if (entry.section === "lead") {
        lead = { story, entry };
      } else if (entry.section === "pick") {
        picks.push({ story, entry });
      } else {
        const { project } = story.source;

        if (
          project === undefined ||
          newest.get(project) !== story ||
          entry.headline !== story.headline
        ) {
          return yield* new InvalidEdition({ reason: "selection" });
        }

        shipping.push({ story, entry });
      }
    }

    if (!lead) {
      return yield* new InvalidEdition({ reason: "format" });
    }

    return { lead, picks, shipping } satisfies Edition;
  }
);
