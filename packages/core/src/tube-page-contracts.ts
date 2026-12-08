import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

export class SeekOutOfRange extends Schema.TaggedError<
  SeekOutOfRange,
  { readonly brand: unique symbol }
>()("SeekOutOfRange", {
  durationSeconds: Schema.Int,
  message: Schema.String,
  seconds: Schema.Int,
}) {}

const Seconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const TubeVideoDetails = Schema.Struct({
  channel: Schema.String,
  channelUrl: Schema.String,
  durationSeconds: Seconds,
  id: Schema.String,
  published: Schema.String,
  sections: Schema.Array(Schema.Struct({ at: Seconds, note: Schema.String })),
  summary: Schema.Array(Schema.String),
  take: Schema.String,
  theme: Schema.String,
  tier: Schema.String,
  title: Schema.String,
  url: Schema.String,
});

export const currentVideoContract = defineContract("currentVideo", {
  annotations: {
    idempotent: true,
    readOnly: true,
    title: "The video on this page",
  },
  description:
    "Read the RatTube video on this page: title, channel, length, our take, summary, and section notes with their start times in seconds. Browser-only; it reads the page the person has open.",
  failure: Schema.Never,
  input: Schema.Struct({}),
  output: TubeVideoDetails,
});

export const seekVideoContract = defineContract("seekVideo", {
  annotations: {
    idempotent: true,
    readOnly: false,
    title: "Play this page's video from a time",
  },
  description:
    "Play the video on this page from a time in seconds, such as a section's start time from the video's section notes. Browser-only; it changes what the person's player shows and nothing else.",
  failure: SeekOutOfRange,
  input: Schema.Struct({ seconds: Seconds }),
  output: Schema.Struct({ id: Schema.String, seconds: Seconds }),
});

export const tubePageContracts = [
  currentVideoContract,
  seekVideoContract,
] as const;
