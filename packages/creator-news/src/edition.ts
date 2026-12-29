import { Effect, Schema } from "effect";

import {
  explain,
  inputFields,
  inputProblem,
  rules,
  strictInput,
} from "./input.js";
import { NewsItemSchema, singleLine } from "./snapshot.js";
import type { Story } from "./snapshot.js";

const boilerplate =
  /\b(?:exciting|game[ -]?changing|delve\w*|elevat\w+|seamless\w*|revolutionary|groundbreaking|cutting[ -]edge|supercharg\w+|best[ -]in[ -]class)\b/iu;

const contact =
  /:\/\/|\b(?:mailto:|www\.)|\/\/[\w.-]+\.[a-z]{2,}|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/iu;

const localPath =
  /(?:~|\/(?:home|Users|private|root|tmp|var|etc))\/|[a-z]:\\|\\\\[\w.-]+\\/iu;

const localHost =
  /\b(?:[\w-]+\.)+(?:internal|intranet|local|localhost|ts\.net)\b|\blocalhost(?::\d+|\/)/iu;

const localAddress =
  /\b(?:(?:10|127)\.\d{1,3}|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2}\b|\[::1\]/u;

const assignment =
  /(?:\b|_)(?:password|passwd|credentials?|(?:access[_-]?)?token|api[_-]?key|secret)["']?\s*[:=]\s*\S/iu;

const exclude = (pattern: RegExp, message: string) =>
  Schema.makeFilter((value: string) => !pattern.test(value), { message });

const copy = singleLine.check(
  exclude(boilerplate, rules.hype),
  exclude(contact, rules.contact),
  exclude(localPath, rules.path),
  exclude(localHost, rules.host),
  exclude(localAddress, rules.host),
  exclude(assignment, rules.assignment)
);

export const entryFields = {
  url: NewsItemSchema.fields.url,
  section: Schema.Literals(["lead", "pick", "shipping"]),
  headline: copy.check(Schema.isMaxLength(105)),
  take: copy.check(Schema.isMaxLength(380)),
};

const Entry = Schema.Struct(entryFields);

export type EditionEntry = typeof Entry.Type;

const checkTake = ({ section, take }: EditionEntry) => {
  const sentences = take.match(/[.!?]+[”"’']?(?=\s|$)/gu)?.length ?? 0;

  if (section === "lead") {
    return (
      (sentences >= 2 && sentences <= 3 && /[.!?][”"’']?$/u.test(take)) ||
      rules.leadTake
    );
  }

  if (sentences > 1 || take.length > (section === "pick" ? 160 : 100)) {
    return section === "pick" ? rules.pickTake : rules.shippingTake;
  }

  return true;
};

export const EditionSchema = Schema.Array(Entry).check(
  Schema.makeFilter((rows) => {
    if (rows[0]?.section !== "lead") {
      return { path: [0, "section"], issue: rules.lead };
    }

    let index = 1;

    while (rows[index]?.section === "pick" && index <= 6) {
      index += 1;
    }

    if (
      index < 5 ||
      rows[index]?.section === "pick" ||
      rows[index]?.section === "lead"
    ) {
      return { path: [index, "section"], issue: rules.picks };
    }

    if (index === rows.length) {
      return { path: [index, "section"], issue: rules.shipping };
    }

    for (const [position, entry] of rows.entries()) {
      if (position >= index && entry.section !== "shipping") {
        return { path: [position, "section"], issue: rules.shipping };
      }

      const issue = checkTake(entry);

      if (issue !== true) {
        return { path: [position, "take"], issue };
      }
    }

    return true;
  })
);

export class InvalidEdition extends Schema.TaggedError<
  InvalidEdition,
  { readonly brand: unique symbol }
>()("InvalidEdition", {
  reason: Schema.Literals(["format", "selection", "evidence"]),
  document: Schema.Literals(["Edition", "Reading list", "Proposal"]),
  ...inputFields,
}) {
  override get message() {
    return explain(this.document, this);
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

const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(EditionSchema),
  strictInput
);

export const readEdition = Effect.fn("CreatorNews.readEdition")(
  function* readEdition(
    text: string,
    stories: readonly Story[],
    document: "Edition" | "Proposal" = "Edition"
  ) {
    const rows = yield* decode(text).pipe(
      Effect.mapError(
        (error) =>
          new InvalidEdition({
            reason: "format",
            document,
            ...inputProblem(error),
          })
      )
    );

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

    for (const [index, entry] of rows.entries()) {
      const story = byUrl.get(entry.url);

      const refuse = (field: "url" | "headline", rule: string) =>
        new InvalidEdition({
          document,
          reason: "selection",
          row: index + 1,
          field,
          rule,
        });

      if (!story) {
        return yield* refuse(
          "url",
          "Choose a link from the approved snapshot."
        );
      }

      if (seen.has(story)) {
        return yield* refuse(
          "url",
          "Choose each story only once, including its other registry links."
        );
      }

      seen.add(story);

      if (entry.section === "lead") {
        lead = { story, entry };
      } else if (entry.section === "pick") {
        picks.push({ story, entry });
      } else {
        const { project } = story.source;

        if (project === undefined || newest.get(project) !== story) {
          return yield* refuse(
            "url",
            "Choose the latest release of the project for shipping notes."
          );
        }

        if (entry.headline !== story.headline) {
          return yield* refuse(
            "headline",
            "Use the project name and version from the selected release."
          );
        }

        shipping.push({ story, entry });
      }
    }

    if (!lead) {
      return yield* new InvalidEdition({
        reason: "format",
        document,
        row: 1,
        field: "section",
        rule: rules.lead,
      });
    }

    return { lead, picks, shipping } satisfies Edition;
  }
);
