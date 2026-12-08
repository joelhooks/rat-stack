import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import {
  probeMessages,
  sameOrigin,
} from "../../../scripts/webmcp-probe-messages.ts";
import { fenceMessage, placeholderValue } from "./fixtures/fence-message.js";

const rendered = (value: string, count: number) => [
  probeMessages.chromeExited(value),
  probeMessages.commandFailed(value, value),
  probeMessages.commandTimedOut(value, count),
  probeMessages.fetchFailed(value, value),
  probeMessages.missingTools(value, count, [value, value]),
  probeMessages.noApi(value),
  probeMessages.noChrome,
  probeMessages.noForm(value),
  probeMessages.noMatches(value, value),
  probeMessages.noPageTarget,
  probeMessages.noToken,
  probeMessages.notDeclarative(value),
  probeMessages.pageThrew(value, value),
  probeMessages.socketClosed(value),
  probeMessages.socketRefused(value),
  probeMessages.tokenExpiring(count),
  probeMessages.wrongOrigin(value, value),
];

it.prop(
  "every WebMCP probe failure follows the fence grammar",
  { count: Schema.Int, value: placeholderValue },
  ({ count, value }) => {
    for (const message of rendered(value, count)) {
      expect(fenceMessage(message), message).toBeDefined();
    }

    expect(Object.keys(probeMessages)).toHaveLength(
      rendered(value, count).length
    );
  }
);

it("a token matches the probed origin only on scheme, host, and port", () => {
  expect(sameOrigin("https://ratstack.sh:443", "https://ratstack.sh")).toBe(
    true
  );
  expect(sameOrigin("https://ratstack.sh", "https://ratstack.sh/")).toBe(true);
  expect(sameOrigin("https://www.ratstack.sh", "https://ratstack.sh")).toBe(
    false
  );
  expect(sameOrigin("not a url", "https://ratstack.sh")).toBe(false);
});
