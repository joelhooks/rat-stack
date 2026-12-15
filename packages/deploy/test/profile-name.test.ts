import { expect, it } from "@effect/vitest";
import { Exit, Schema } from "effect";

import { ProfileNameSchema, profileSegment } from "../src/profile-name.js";

const isUriSegment = (value: string) => {
  try {
    encodeURIComponent(value);

    return true;
  } catch {
    return false;
  }
};

const fromSegment = (segment: string) =>
  segment
    .split(/(?<surrogate>%u[0-9A-F]{4})/u)
    .map((part) =>
      part.startsWith("%u")
        ? String.fromCodePoint(Number.parseInt(part.slice(2), 16))
        : decodeURIComponent(part)
    )
    .join("");

it.prop(
  "a profile decodes only when it is a URI segment, and its receipt folder names it alone",
  { profile: Schema.String },
  ({ profile }) => {
    const wellFormed = isUriSegment(profile);

    expect(
      Exit.isSuccess(Schema.decodeUnknownExit(ProfileNameSchema)(profile))
    ).toBe(profile.length > 0 && wellFormed);
    expect(
      !wellFormed || profileSegment(profile) === encodeURIComponent(profile)
    ).toBe(true);
    expect(fromSegment(profileSegment(profile))).toBe(profile);
  },
  { arbitrary: { runs: 500 } }
);
