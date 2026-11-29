import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { listBrainSources } from "../src/brain-source.ts";

it.effect("rejects sibling Brain files that would claim the same route", () =>
  Effect.gen(function* rejectTwin() {
    const error = yield* Effect.flip(
      listBrainSources(["foo.mdfx", "foo.svx"], ".brain/areas")
    );

    expect(error.message).toContain(
      "Both .brain/areas/foo.svx and .brain/areas/foo.mdfx exist. They map to the same route. Fix: delete or merge one."
    );
  })
);

it.effect(
  "lists either Brain suffix without treating other files as pages",
  () =>
    Effect.gen(function* listSingleFiles() {
      for (const file of ["foo.svx", "foo.mdfx"]) {
        const files = yield* listBrainSources([file, "README.md"]);

        expect(files).toEqual([file]);
      }
    })
);
