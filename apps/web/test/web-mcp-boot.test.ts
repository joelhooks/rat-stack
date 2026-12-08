import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Schema } from "effect";

import {
  TubeSeekDetail,
  tubeSeekEvent,
} from "../src/client/tube/effect-ui-model.js";
import {
  answerAgentForms,
  supportsDeclarativeTools,
} from "../src/client/web-mcp-boot.js";
import type { AgentFormAnswer } from "../src/client/web-mcp-boot.js";
import { dispatchSeek, pageFacts } from "../src/client/web-mcp-page.js";

const mountForms = () => {
  document.body.innerHTML = [
    '<form toolname="search"><input name="query" value="capability"></form>',
    '<form id="plain"><input name="query" value="ignored"></form>',
  ].join("");

  return {
    declared: document.querySelector<HTMLFormElement>("form[toolname]"),
    plain: document.querySelector<HTMLFormElement>("#plain"),
  };
};

const submit = (form: HTMLFormElement | null, agentInvoked: boolean) => {
  const responses: Promise<unknown>[] = [];
  const event = new Event("submit", { bubbles: true, cancelable: true });

  if (agentInvoked) {
    Object.defineProperties(event, {
      agentInvoked: { value: true },
      respondWith: {
        value: (response: Promise<unknown>) => {
          responses.push(response);
        },
      },
    });
  }

  form?.dispatchEvent(event);

  return { prevented: event.defaultPrevented, responses };
};

it.effect(
  "an agent submit before the tools load waits for the answerer and gets the contract's answer",
  () =>
    Effect.gen(function* earlyAgentSubmit() {
      const { declared } = mountForms();
      const signal = yield* Effect.abortSignal;
      const answerer = yield* Deferred.make<AgentFormAnswer>();
      answerAgentForms(document, Deferred.await(answerer), signal);

      const early = submit(declared, true);
      expect(early.prevented).toBe(true);
      expect(early.responses).toHaveLength(1);

      yield* Deferred.succeed(answerer, (name, input) =>
        Effect.succeed({ input, name })
      );

      const answered = yield* Effect.promise(() =>
        Promise.all(early.responses)
      );

      expect(answered).toEqual([
        { input: { query: "capability" }, name: "search" },
      ]);
    }).pipe(Effect.scoped)
);

it.effect(
  "a person's submit and an agent submit on a form without a toolname pass through untouched",
  () =>
    Effect.gen(function* passThrough() {
      const { declared, plain } = mountForms();
      const signal = yield* Effect.abortSignal;
      answerAgentForms(
        document,
        Effect.succeed((name, input) => Effect.succeed({ input, name })),
        signal
      );

      expect(submit(declared, false)).toEqual({
        prevented: false,
        responses: [],
      });
      expect(submit(plain, true)).toEqual({ prevented: false, responses: [] });
    }).pipe(Effect.scoped)
);

it("declarative forms count only where SubmitEvent knows agentInvoked", () => {
  expect(supportsDeclarativeTools({})).toBe(false);
  expect(supportsDeclarativeTools({ SubmitEvent: { prototype: {} } })).toBe(
    false
  );
  expect(
    supportsDeclarativeTools({
      SubmitEvent: { prototype: { agentInvoked: false } },
    })
  ).toBe(true);
  expect(supportsDeclarativeTools(globalThis)).toBe(false);
});

it("dispatchSeek sends the event the Tube component decodes", () => {
  const seen: unknown[] = [];

  const listener = (event: Event) => {
    seen.push(event instanceof CustomEvent ? event.detail : null);
  };

  document.addEventListener(tubeSeekEvent, listener);
  dispatchSeek(document)({ id: "SxdOUGdseq4", seconds: 98 });
  document.removeEventListener(tubeSeekEvent, listener);

  expect(
    seen.map((detail) => Schema.decodeUnknownSync(TubeSeekDetail)(detail))
  ).toEqual([{ id: "SxdOUGdseq4", seconds: 98 }]);
});

it("pageFacts trims a trailing slash and reads no handoff off Tube video pages", () => {
  document.body.innerHTML =
    '<script id="reader-effect-ui-handoff" type="application/json">not json</script>';
  window.history.replaceState(null, "", "/lore/one-capability-every-surface/");

  const facts = pageFacts(document);

  expect(facts.path).toBe("/lore/one-capability-every-surface");
  expect(facts.video._tag).toBe("None");
});
