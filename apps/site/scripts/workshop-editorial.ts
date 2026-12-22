import {
  PublishedExercise,
  ScheduledRun,
  WorkshopLink,
  WorkshopPrepItem,
} from "@rat-stack/core/workshop-content";
import type { WorkshopPublicData } from "@rat-stack/core/workshop-content";
import { Schema } from "effect";

const Status = Schema.Literals(["draft", "published"]);

const EditorialLink = Schema.Struct({
  ...WorkshopLink.fields,
  url: Schema.String.check(Schema.isPattern(/^https:\/\/[^\s/]+(?:\/\S*)?$/u)),
  why: Schema.NonEmptyString,
});

const EditorialPrepItem = Schema.Struct({
  ...WorkshopPrepItem.fields,
  item: Schema.NonEmptyString,
});

export const Workshop = Schema.Struct({
  links: Schema.Struct({
    links: Schema.Array(EditorialLink),
    never: Schema.Array(Schema.String),
    note: Schema.String,
    status: Status,
  }),
  prep: Schema.Struct({
    items: Schema.Array(EditorialPrepItem),
    note: Schema.String,
    status: Status,
  }),
  runs: Schema.Array(ScheduledRun),
  starterPublic: Schema.Boolean,
});

export const Exercise = Schema.Struct({
  ...PublishedExercise.fields,
  status: Status,
  title: Schema.NonEmptyString,
});

const forbiddenRepo = /(?:^|\/)(?:rat-king-infra|herdr-worktrees)(?:$|[/?#])/u;

const starterRepo =
  /(?:^|\/)(?:tokenmaxx-starter|workshop-starter)(?:$|[/?#])/u;

export const publishWorkshop = (
  workshop: typeof Workshop.Type,
  exercises: readonly (typeof Exercise.Type)[]
): typeof WorkshopPublicData.Type => ({
  exercises: exercises.filter(
    (exercise): exercise is typeof PublishedExercise.Type =>
      exercise.status === "published"
  ),
  links: {
    links:
      workshop.links.status === "published"
        ? workshop.links.links.filter(
            (link) =>
              link.public &&
              (link.needs !== "starterPublic" || workshop.starterPublic) &&
              !forbiddenRepo.test(link.repo) &&
              !forbiddenRepo.test(link.url) &&
              (workshop.starterPublic ||
                (!starterRepo.test(link.repo) &&
                  !starterRepo.test(link.url))) &&
              !workshop.links.never.some((name) =>
                link.repo.split("/").includes(name)
              )
          )
        : [],
    status:
      workshop.links.status === "published" ? "published" : "not-yet-published",
  },
  prep: {
    items:
      workshop.prep.status === "published"
        ? workshop.prep.items.filter(
            (item) => item.needs !== "starterPublic" || workshop.starterPublic
          )
        : [],
    status:
      workshop.prep.status === "published" ? "published" : "not-yet-published",
  },
  runs: workshop.runs,
});
