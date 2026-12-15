import { Schema } from "effect";

const LONE_SURROGATE = /\p{Surrogate}/u;

export const isWellFormedProfile = (value: string) =>
  !LONE_SURROGATE.test(value);

export const profileNameRefusal =
  "Profile name is not well-formed Unicode. It names the receipt folder under `.rat/deploy/`, and a lone surrogate has no file name. Fix: pass `--profile` with the exact name `pnpm alchemy profile show` prints.";

export const ProfileNameSchema = Schema.NonEmptyString.check(
  Schema.makeFilter((value: string) =>
    isWellFormedProfile(value) ? undefined : profileNameRefusal
  )
);

const loneSurrogateSegment = (character: string) =>
  `%u${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;

export const profileSegment = (profile: string) =>
  Array.from(profile, (character) =>
    isWellFormedProfile(character)
      ? encodeURIComponent(character)
      : loneSurrogateSegment(character)
  ).join("");

export const profileFolder = (root: string, profile: string) =>
  `${root}/${profileSegment(profile)}`;
