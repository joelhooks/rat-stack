import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";

import { toCatalog } from "../src/catalog-model.js";
import { projectDiscovery } from "../src/discovery.js";
import { Approval, defineContract, implement } from "../src/index.js";
import { toExecuteCapability } from "../src/to-code-mode.js";
import {
  firstClause,
  guideEntry,
  measureGuide,
  toGuide,
} from "../src/to-guide.js";
import { approved, checkedInput, echo, Greeter, greet } from "./fixtures.js";

const sentence = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z ,()-]{0,40}$/u)
);

const shout = implement(
  defineContract("shout", {
    annotations: { readOnly: true },
    description: "Shout text back. Uppercases every letter.",
    failure: Schema.Never,
    guide: { example: { text: "hi" }, job: "Make text loud" },
    input: Schema.Struct({
      loud: Schema.optional(Schema.Boolean),
      text: Schema.String,
    }),
    output: Schema.Struct({ text: Schema.String }),
  }),
  ({ text }) => Effect.succeed({ text: text.toUpperCase() })
);

const checkedWithBadExample = implement(
  defineContract("checkedWithBadExample", {
    annotations: { readOnly: true },
    description: "Count values",
    failure: Schema.Never,
    guide: { example: { values: [] }, job: "Count some values" },
    input: Schema.Struct({
      values: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
    }),
    output: Schema.Finite,
  }),
  ({ values }) => Effect.succeed(values.length)
);

describe("firstClause", () => {
  it.prop(
    "keeps the first sentence of the first line and drops the rest",
    { head: sentence, tail: sentence },
    ({ head, tail }) => {
      expect(firstClause(`${head}. ${tail}\nmore`)).toBe(head.trim());
      expect(firstClause(`${head}: ${tail}`)).toBe(head.trim());
      expect(firstClause(head)).toBe(head.trim());
    }
  );
});

describe("guideEntry", () => {
  it("lists required inputs first and carries the job and its example", () => {
    const entry = guideEntry(shout.contract, { prefix: "/api" });

    expect(entry.inputs).toEqual([
      { name: "text", required: true },
      { name: "loud", required: false },
    ]);
    expect(entry).toMatchObject({
      example: { text: "hi" },
      job: "Make text loud",
      measurable: true,
      method: "POST",
      path: "/api/shout",
      summary: "Shout text back",
    });
  });

  it("uses an empty call only when the input accepts it", () => {
    expect(guideEntry(echo.contract).example).toBeUndefined();
    expect(guideEntry(checkedInput.contract).example).toBeUndefined();
    expect(guideEntry(checkedWithBadExample.contract).example).toBeUndefined();
  });

  it("never measures approval-gated tools or code-mode execute", () => {
    const execute = toExecuteCapability([echo]).capability;

    expect(guideEntry(approved.contract).measurable).toBe(false);
    expect(guideEntry(greet.contract).measurable).toBe(false);
    expect(execute.contract.annotations.readOnly).toBe(true);
    expect(guideEntry(execute.contract).measurable).toBe(false);
  });

  it("refuses a job without an example at compile time", () => {
    const contract = defineContract("jobOnly", {
      description: "A job with no example",
      failure: Schema.Never,
      // @ts-expect-error -- A guide job must name an example call.
      guide: { job: "Do something" },
      input: Schema.Struct({ id: Schema.String }),
      output: Schema.String,
    });

    expect(contract.guide.job).toBe("Do something");
  });
});

const discovery = projectDiscovery(toCatalog([shout, checkedWithBadExample]));

const encodeDetails = Schema.encodeSync(discovery.details.contract.output);

const encodePage = Schema.encodeSync(discovery.search.contract.output);

it.effect(
  "shares validated guide fields between describe and exact search",
  () =>
    Effect.gen(function* discoveryGuides() {
      const { tools } = encodeDetails(
        yield* discovery.details.handler({
          paths: ["shout", "checkedWithBadExample"],
        })
      );

      expect(tools[0]).toMatchObject({
        path: "shout",
        summary: "Shout text back. Uppercases every letter.",
        example: "return await tools.shout(input);",
        guide: {
          inputs: [
            { name: "text", required: true },
            { name: "loud", required: false },
          ],
          example: { text: "hi" },
          job: "Make text loud",
          summary: "Shout text back",
        },
      });
      expect(tools[1]).toHaveProperty("guide.job", "Count some values");
      expect(tools[1]).not.toHaveProperty("guide.example");

      const page = encodePage(
        yield* discovery.search.handler({ query: "shout" })
      );

      expect(page).toHaveProperty("inline", tools[0]);
    })
);

describe("measureGuide", () => {
  it.effect(
    "measures each read-only example's JSON response and skips the rest",
    () =>
      Effect.gen(function* measureFixtures() {
        const sizes = yield* measureGuide([
          shout,
          checkedWithBadExample,
          approved,
          greet,
        ]).pipe(
          Effect.provide(Layer.mergeAll(Greeter.layer, Approval.denyAll))
        );

        expect([...sizes.keys()]).toEqual(["shout"]);
        expect(sizes.get("shout")).toBe(JSON.stringify({ text: "HI" }).length);
        expect(toGuide([shout, greet]).map((entry) => entry.name)).toEqual([
          "shout",
          "greet",
        ]);
      })
  );
});
