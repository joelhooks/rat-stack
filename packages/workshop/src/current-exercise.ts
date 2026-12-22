import type {
  PublishedExercise,
  WorkshopPublicData,
} from "@rat-stack/core/workshop-content";
import { DateTime } from "effect";

import type { CurrentExercise } from "./workshop-contracts.js";

export const exerciseSummary = ({
  id,
  section,
  title,
}: typeof PublishedExercise.Type) => ({ id, section, title });

export const currentWorkshopExercise = (
  data: typeof WorkshopPublicData.Type,
  run: string,
  now: number
): typeof CurrentExercise.Type => {
  const blocks =
    data.runs.find((candidate) => candidate.date === run)?.blocks ?? [];

  const block = blocks.find((candidate) => {
    const start = DateTime.toEpochMillis(DateTime.makeUnsafe(candidate.start));
    const end = DateTime.toEpochMillis(DateTime.makeUnsafe(candidate.end));

    return start <= now && now < end;
  });

  if (block !== undefined) {
    return {
      block,
      exercises:
        block.kind === "break"
          ? []
          : data.exercises
              .filter((exercise) => exercise.section === block.id)
              .map(exerciseSummary),
      status: "running",
    };
  }

  return {
    nextStart:
      blocks.find(
        (candidate) =>
          DateTime.toEpochMillis(DateTime.makeUnsafe(candidate.start)) > now
      )?.start ?? null,
    status: "not-running",
  };
};
