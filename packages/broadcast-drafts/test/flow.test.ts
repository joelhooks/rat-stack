import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect } from "effect";

import {
  caseNames,
  runCase,
  runSuite,
  runHistory,
  History,
} from "../src/conformance.ts";
import type { OpenPair } from "../src/conformance.ts";
import { openHost } from "../src/host.ts";
import { memoryStorage } from "../src/memory.ts";

const pair: OpenPair = Effect.fnUntraced(function* pair(ports, now) {
  const storage = yield* memoryStorage(now);

  return [
    yield* openHost(storage, ports),
    yield* openHost(storage, ports),
  ] as const;
});

it.effect.prop(
  "no history offers unapproved text, destination or time",
  { steps: Arbitrary.schema(History) },
  ({ steps }) => runHistory(pair, steps)
);

for (const name of caseNames) {
  it.effect(name, () => runCase(pair, name));
}

it.effect("a second app uses a local review inbox", () =>
  Effect.gen(function* secondApp() {
    const inbox = new Map<string, string>();

    const open: OpenPair = (ports, now) =>
      pair(
        {
          ...ports,
          approval: {
            ask: Effect.fnUntraced(function* ask(card) {
              inbox.set(card.id, card.prepared.mail.subject);
              yield* ports.approval.ask(card);
            }),
            notify: ports.approval.notify,
          },
        },
        now
      );

    yield* runSuite(open);
    expect(inbox.get("sample")).toBe("Lake level");
  })
);
