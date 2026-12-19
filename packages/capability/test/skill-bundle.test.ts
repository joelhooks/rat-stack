import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { mcpSkillOptions } from "../src/skill-bundle.js";

const skill = {
  files: [
    { path: "SKILL.md", text: "Read records" },
    { path: "docs/a b.md", text: "Example" },
  ],
  name: "read-records",
  version: "1",
} as const;

it("keeps the default URI and encoded files when no authority is supplied", () => {
  const expected = {
    files: { "SKILL.md": "Read records", "docs/a%20b.md": "Example" },
    uri: "skill://rat-stack/read-records/SKILL.md",
  };

  expect(mcpSkillOptions(skill)).toEqual(expected);
  expect(mcpSkillOptions(skill, { authority: undefined })).toEqual(expected);
});

it.prop(
  "places a custom authority before the unchanged skill path",
  { authority: Schema.Literals(["docs.example.org", "my-tools", "Dev_2"]) },
  ({ authority }) => {
    expect(mcpSkillOptions(skill, { authority }).uri).toBe(
      `skill://${authority}/read-records/SKILL.md`
    );
  }
);

it("rejects empty authorities, whitespace and URI delimiters", () => {
  for (const authority of [
    "",
    " ",
    "a b",
    "a\n",
    "a/b",
    "a?b",
    "a#b",
    "a@b",
    "a:b",
    "a\\b",
    "a%2Fb",
  ]) {
    expect(() => mcpSkillOptions(skill, { authority })).toThrow();
  }
});
