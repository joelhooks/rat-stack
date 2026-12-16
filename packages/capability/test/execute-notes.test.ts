import { describe, expect, it } from "@effect/vitest";
import { Arbitrary, Schema } from "effect";

import { toCodeMode, toExecuteCapability } from "../src/to-code-mode.js";
import { echo, greet } from "./fixtures.js";

const placements = ["inline", "search", "signatures", undefined] as const;

const guidance = Arbitrary.schema(
  Schema.Array(Schema.String.check(Schema.isMaxLength(50))).check(
    Schema.isMaxLength(8)
  )
);

describe("execute description notes", () => {
  for (const declarations of placements) {
    const plain = toExecuteCapability([echo, greet], { declarations })
      .capability.contract.description;

    it.prop(
      `both projections append only nonblank guidance after ${declarations ?? "automatic"} declarations`,
      { notes: guidance },
      ({ notes }) => {
        const options = {
          declarations,
          notes: ["", " \n ", ...notes.map((note) => ` ${note} `)],
        };

        const expected = [
          plain,
          ...notes.flatMap((note) => (note.trim() === "" ? [] : [note.trim()])),
        ].join("\n\n");

        expect(
          toExecuteCapability([echo, greet], options).capability.contract
            .description
        ).toBe(expected);
        expect(
          toCodeMode([echo, greet], options).toolkit.tools.execute.description
        ).toBe(expected);
      }
    );
  }

  it("counts separators against the static guidance cap", () => {
    const note = "a".repeat(1024);

    expect(() => toCodeMode([echo], { notes: [note, note] })).toThrow(/2048/u);
    expect(
      toExecuteCapability([echo], {
        notes: [note.repeat(2)],
      }).capability.contract.description.endsWith(note.repeat(2))
    ).toBe(true);
  });
});
