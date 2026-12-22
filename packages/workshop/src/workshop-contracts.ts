import { defineContract } from "@rat-stack/capability/contract";
import { AssetReadError } from "@rat-stack/core/contracts";
import {
  PublishedExercise,
  WorkshopBlock,
  WorkshopItemId,
  WorkshopLinks,
  WorkshopPrep,
  WorkshopRun,
} from "@rat-stack/core/workshop-content";
import { Schema } from "effect";

const ExerciseSummary = Schema.Struct({
  id: WorkshopItemId,
  section: WorkshopItemId,
  title: Schema.String,
});

const WorkshopSchedule = Schema.Struct({ runs: Schema.Array(WorkshopRun) });

const ExerciseList = Schema.Struct({
  exercises: Schema.Array(ExerciseSummary),
});

export const CurrentExercise = Schema.Union([
  Schema.Struct({
    block: WorkshopBlock,
    exercises: Schema.Array(ExerciseSummary),
    status: Schema.Literal("running"),
  }),
  Schema.Struct({
    nextStart: Schema.NullOr(Schema.String),
    status: Schema.Literal("not-running"),
  }),
]);

export class UnknownExercise extends Schema.TaggedError<
  UnknownExercise,
  { readonly brand: unique symbol }
>()("UnknownExercise", { id: Schema.String, message: Schema.String }) {}

export const workshopScheduleContract = defineContract("workshopSchedule", {
  annotations: { idempotent: true, readOnly: true },
  description: "Read workshop runs and UTC blocks.",
  failure: AssetReadError,
  input: Schema.Struct({}),
  output: WorkshopSchedule,
});

export const workshopPrepContract = defineContract("workshopPrep", {
  annotations: { idempotent: true, readOnly: true },
  description: "Read published workshop prep.",
  failure: AssetReadError,
  input: Schema.Struct({}),
  output: WorkshopPrep,
});

export const workshopLinksContract = defineContract("workshopLinks", {
  annotations: { idempotent: true, readOnly: true },
  description: "Read published workshop links.",
  failure: AssetReadError,
  input: Schema.Struct({}),
  output: WorkshopLinks,
});

export const listExercisesContract = defineContract("listExercises", {
  annotations: { idempotent: true, readOnly: true },
  description: "List published workshop exercises.",
  failure: AssetReadError,
  input: Schema.Struct({}),
  output: ExerciseList,
});

export const readExerciseContract = defineContract("readExercise", {
  annotations: { idempotent: true, readOnly: true },
  description: "Read a published exercise.",
  failure: Schema.Union([UnknownExercise, AssetReadError]),
  input: Schema.Struct({ id: Schema.String }),
  output: PublishedExercise,
});

export const currentExerciseContract = defineContract("currentExercise", {
  annotations: { idempotent: true, readOnly: true },
  description: "Read the current block for a run's ISO date.",
  failure: AssetReadError,
  input: Schema.Struct({ run: Schema.String }),
  output: CurrentExercise,
});
