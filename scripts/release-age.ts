import { Schema } from "effect";

export const millisecondsPerMinute = 60_000;

export const defaultWindowMinutes = 24 * 60;

export const ReleaseAgeConfig = Schema.Struct({
  minimumReleaseAge: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
  ),
  minimumReleaseAgeExclude: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const ReleaseAgeConfigJson = Schema.fromJsonString(ReleaseAgeConfig);

export const exactPin =
  /^(?<name>(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+)@(?<version>\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?(?:\+[a-z0-9.-]+)?)$/iu;

export const PublishTimes = Schema.Record(Schema.String, Schema.String);

export class ReleaseTooYoung extends Schema.TaggedError<
  ReleaseTooYoung,
  { readonly brand: unique symbol }
>()("ReleaseTooYoung", { message: Schema.String }) {}
