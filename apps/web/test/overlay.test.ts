import { expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { BrowserHost } from "effect/ui/html";
import { HtmlLocator, ssr } from "effect/ui/html/testing";
import { Story, TestHost } from "effect/ui/testing";

import { initialInspector, RatInspector } from "../src/dev/client/component.js";
import { Inspect } from "../src/dev/client/devtools.js";
import { InspectorMessage } from "../src/dev/client/message.js";
import { InspectorRequest, Model } from "../src/dev/client/model.js";

it.layer(TestHost.layer())("overlay render", (test) => {
  test.effect("renders a closed launcher before taking any input", () =>
    Effect.gen(function* closedLauncher() {
      const { html } = yield* ssr(RatInspector, {});
      const page = new DOMParser().parseFromString(html, "text/html");

      expect(
        HtmlLocator.getByRole(page, "button", { name: "Rat devtools (⌘K)" })
          .textContent
      ).toBe("🐀");
      expect(
        HtmlLocator.queryAllByRole(page, "region", { name: "Rat devtools" })
      ).toEqual([]);
    })
  );
});

it.effect(
  "a mounted textarea follows the Model after the person edits it",
  () =>
    Effect.gen(function* mountedInput() {
      const container = document.createElement("div");

      const root = yield* BrowserHost.mountEffect(RatInspector, {}, container, {
        head: false,
      });

      root.send(InspectorMessage.SelectedTab({ tab: "contracts" }));
      root.send(InspectorMessage.Toggled());
      yield* Effect.yieldNow;

      const input = container.querySelector("textarea");

      if (input === null) {
        throw new Error("Expected the contract JSON textarea");
      }

      expect(input.value).toBe("{}");
      input.value = '{"typed":true}';
      input.dispatchEvent(new Event("input", { bubbles: true }));
      yield* Effect.yieldNow;
      expect(root.model()?.input).toBe('{"typed":true}');

      root.send(InspectorMessage.ChangedInput({ value: '{"fromModel":true}' }));
      yield* Effect.yieldNow;
      expect(container.querySelector("textarea")).toBe(input);
      expect(input.value).toBe('{"fromModel":true}');
    })
);

const call = (index: number) => ({
  as: null,
  capability: "search",
  durationMs: 2,
  index,
  outcome: Schema.TaggedStruct("Succeeded", {}).make({}),
});

it.effect(
  "refresh keeps a mounted call control when a newer call appears",
  () =>
    Effect.gen(function* refreshCalls() {
      const container = document.createElement("div");

      const root = yield* BrowserHost.mountEffect(RatInspector, {}, container, {
        head: false,
      });

      root.send(InspectorMessage.Toggled());
      root.send(
        InspectorMessage.Loaded({
          generation: 1,
          value: {
            entries: [call(0)],
            firstIndex: 0,
            matched: 1,
            nextIndex: 1,
          },
        })
      );
      yield* Effect.yieldNow;

      const selected = HtmlLocator.getByRole(container, "button", {
        name: "Select call 0",
      });

      root.send(InspectorMessage.Refreshed());
      yield* Effect.yieldNow;
      expect(container.contains(selected)).toBe(true);

      root.send(
        InspectorMessage.Loaded({
          generation: 2,
          value: {
            entries: [call(0), call(1)],
            firstIndex: 0,
            matched: 2,
            nextIndex: 2,
          },
        })
      );
      yield* Effect.yieldNow;

      const calls = HtmlLocator.queryAllByRole(container, "button", {
        name: /^Select call /u,
      });

      expect(calls.map((button) => button.textContent)).toEqual(["1", "0"]);
      expect(calls[1]).toBe(selected);
    })
);

it.effect(
  "signing in keeps the selected person through tabs and closing the inspector",
  () =>
    Effect.gen(function* selectedPerson() {
      const story = yield* Story.make(RatInspector, {});
      const fixture = initialInspector();
      const person = Option.some("person-ada");
      const input = '{"query":"capability"}';

      story
        .given({ ...fixture, open: true })
        .send(InspectorMessage.SelectedTab({ tab: "session" }))
        .send(InspectorMessage.SignedIn())
        .resolve(
          Inspect,
          InspectorMessage.CreatedPerson({
            generation: 1,
            personId: "person-ada",
          })
        )
        .send(InspectorMessage.SelectedTab({ tab: "contracts" }))
        .resolve(Inspect, InspectorMessage.Loaded({ generation: 2, value: [] }))
        .send(InspectorMessage.Closed())
        .send(InspectorMessage.Toggled())
        .resolve(Inspect, InspectorMessage.Loaded({ generation: 3, value: [] }))
        .send(InspectorMessage.ChangedInput({ value: input }))
        .send(InspectorMessage.Submitted())
        .expectExact(
          Inspect.make({
            capability: "search",
            from: fixture.from,
            generation: 4,
            input,
            operation: "run",
            person,
            personName: fixture.personName,
            to: fixture.to,
          })
        )
        .resolve(
          Inspect,
          InspectorMessage.Loaded({ generation: 4, value: [] })
        );

      expect(story.model.person).toStrictEqual(person);
    })
);

it.effect.prop(
  "stale inspector results cannot replace a newer panel",
  {
    generation: Arbitrary.schema(Schema.Int),
    value: Arbitrary.schema(Schema.Json),
  },
  ({ generation, value }) =>
    Effect.gen(function* staleResults() {
      const model = { ...initialInspector(), generation };
      const story = yield* Story.make(RatInspector, {});
      story
        .given(model)
        .send(InspectorMessage.Loaded({ generation: generation - 1, value }))
        .send(
          InspectorMessage.CreatedPerson({
            generation: generation - 1,
            personId: "stale",
          })
        )
        .send(
          InspectorMessage.Failed({
            generation: generation - 1,
            message: "stale",
          })
        );
      expect(story.model).toEqual(model);
    })
);

it.prop(
  "generated inspector histories preserve the Model schema",
  { messages: Arbitrary.schema(Schema.Array(InspectorMessage)) },
  ({ messages }) => {
    const story = Story.start(RatInspector, {});

    for (const message of messages) {
      story.send(message);

      if (
        InspectorRequest.guards.Pending(story.model.request) &&
        story.model.generation !== 0
      ) {
        story.resolve(
          Inspect,
          InspectorMessage.Loaded({
            generation: story.model.generation,
            value: null,
          })
        );
      }

      expect(Schema.is(Model)(story.model)).toBe(true);
    }
  }
);
