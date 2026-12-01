import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { initialInspector, RatInspector } from "../src/dev/client/component.js";
import { Inspect } from "../src/dev/client/devtools.js";
import { InspectorMessage } from "../src/dev/client/message.js";
import { Tab } from "../src/dev/client/model.js";

const button = (name: string) => HtmlLocator.role("button", { name });

const panel = HtmlLocator.role("region", { name: "Rat devtools" });

const textbox = (name: string) => HtmlLocator.role("textbox", { name });

const trigger = button("Rat devtools (⌘K)");

it.effect(
  "the overlay opens, announces a failed inspection, retries, and closes",
  () =>
    Effect.gen(function* failedInspection() {
      const scene = yield* HtmlScene.make(RatInspector, {});

      scene
        .click(trigger)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Loading…");
      scene
        .resolve(
          Inspect,
          InspectorMessage.Failed({
            generation: 1,
            message: "Inspection failed",
          })
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Inspection failed");
      scene
        .click(button("Refresh"))
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent();
      scene.expect(HtmlLocator.role("status")).toExist();
      scene
        .resolve(
          Inspect,
          InspectorMessage.Loaded({
            generation: 2,
            value: "Inspection complete",
          })
        )
        .expect(trigger)
        .toHaveAttribute("aria-expanded", "true");
      scene.expect(HtmlLocator.role("status")).toBeAbsent();
      scene.click(button("Close")).expect(panel).toBeAbsent();
      scene.expectNone();
    })
);

it.effect(
  "keyboard shortcuts work and a selected call updates the recorded-call input",
  () =>
    Effect.gen(function* selectRecordedCall() {
      const scene = yield* HtmlScene.make(RatInspector, {});

      scene
        .fireDocument("keydown", { key: "k", ctrl: true, editable: true })
        .expectDefaultPrevented()
        .resolve(
          Inspect,
          InspectorMessage.Loaded({
            generation: 1,
            value: {
              entries: [
                {
                  as: null,
                  capability: "search",
                  durationMs: 2,
                  index: 7,
                  outcome: Schema.TaggedStruct("Succeeded", {}).make({}),
                },
              ],
              firstIndex: 7,
              matched: 1,
              nextIndex: 8,
            },
          })
        );
      scene.expect(panel).toExist();
      scene.expect(HtmlLocator.role("cell", { name: "search" })).toExist();
      scene
        .click(button("Select call 7"))
        .expect(textbox("Recorded call index"))
        .toHaveValue("7");
      scene
        .fireDocument("keydown", { key: "Escape", editable: true })
        .expect(panel)
        .toBeAbsent();
    })
);

it.effect("Command+K opens the overlay on Mac", () =>
  Effect.gen(function* macShortcut() {
    const scene = yield* HtmlScene.make(RatInspector, {});

    scene
      .fireDocument("keydown", { key: "k", meta: true, editable: true })
      .expectDefaultPrevented()
      .resolve(
        Inspect,
        InspectorMessage.Loaded({ generation: 1, value: null })
      );
    scene.expect(panel).toExist();
  })
);

it.effect(
  "typing sends both contract fields and later Model writes replace the typed text",
  () =>
    Effect.gen(function* controlledContractInputs() {
      const scene = yield* HtmlScene.make(RatInspector, {});

      const initial = {
        ...initialInspector(),
        open: true,
        tab: Tab.make("contracts"),
      };

      const capability = textbox("Capability name");
      const input = textbox("Input as JSON");
      const typed = '{"id":"vision"}';
      const replacement = '{"query":"replacement"}';

      scene.given(initial).expect(input).toHaveValue("{}");
      scene
        .type(capability, "read")
        .type(input, typed)
        .click(button("Run read"))
        .expectExact(
          Inspect.make({
            capability: "read",
            from: initial.from,
            generation: 1,
            input: typed,
            operation: "run",
            person: initial.person,
            personName: initial.personName,
            to: initial.to,
          })
        );
      scene
        .resolve(
          Inspect,
          InspectorMessage.Loaded({ generation: 1, value: "Document result" })
        )
        .expect(input)
        .toHaveValue(typed);
      scene
        .given({ ...initial, capability: "search", input: replacement })
        .expect(input)
        .toHaveValue(replacement);
      scene.expect(capability).toHaveValue("search");
    })
);

const foldkitButtons = {
  calls: ["Read call", "Replay and diff", "Diff calls"],
  contracts: ["Describe", "Run search"],
  machines: [],
  session: ["Sign in ada@rat.test", "Use the default person"],
};

it.effect.prop(
  "each inspector tab keeps the Foldkit panel's visible actions",
  { tab: Arbitrary.schema(Tab) },
  ({ tab }) =>
    Effect.gen(function* tabParity() {
      const scene = yield* HtmlScene.make(RatInspector, {});
      scene.given({ ...initialInspector(), open: true, tab });
      scene.expect(panel).toExist();
      scene.expect(button(tab)).toHaveAttribute("aria-pressed", "true");

      for (const name of [
        "calls",
        "contracts",
        "machines",
        "session",
        "Close",
        "Refresh",
        ...foldkitButtons[tab],
      ]) {
        scene.expect(button(name)).toExist();
      }
    })
);
