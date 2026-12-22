import { expect, it } from "@effect/vitest";
import { Effect, Result, Schema } from "effect";
import { View } from "effect/ui";

import { JsonRender } from "../src/index.js";

const tree = (text: Schema.Json) => ({
  root: "note",
  elements: { note: { type: "Text", props: { text } } },
});

it.effect(
  "renders projected state and distinguishes shape errors from prop errors",
  () =>
    Effect.gen(function* renderProjectedState() {
      const json = yield* JsonRender;

      const ui = json.rendererFor(Schema.Never)(
        { Text: { props: Schema.Struct({ text: Schema.String }) } },
        { Text: ({ text }) => View.text(text) },
        { stateModel: { status: "Ready" } }
      );

      const view = Result.getOrThrow(
        json.renderTree(tree({ $state: "/status" }), ui)
      );

      expect(view).toEqual(View.text("Ready"));
      expect(json.renderTree({}, ui)).toHaveProperty(
        "failure._tag",
        "SchemaError"
      );
      expect(json.renderTree(tree(42), ui)).toHaveProperty(
        "failure._tag",
        "InvalidProps"
      );
    }).pipe(Effect.provide(JsonRender.layer))
);
