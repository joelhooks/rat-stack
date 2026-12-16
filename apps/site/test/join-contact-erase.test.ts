import { expect, it } from "@effect/vitest";
import { ContactRefSchema } from "@rat-stack/core/intake";
import { InterestTokens } from "@rat-stack/core/interest";
import { JoinContactStore, withPending } from "@rat-stack/core/join-interest";
import { Effect, Layer, Redacted, Schema } from "effect";

import {
  memoryStorage,
  memoryIndex,
} from "../../../packages/core/test/fixtures/join-memory.js";
import { joinContactCell } from "../src/interest/join-contact-cell.js";
import { joinContactStoreLayer } from "../src/interest/join-contact-store.js";

it.effect(
  "keeps the sweep's pending index in step with each contact's marker and clears it on erase",
  () =>
    Effect.gen(function* pendingIndex() {
      const index = memoryIndex();
      const cell = joinContactCell(memoryStorage(), index.apply);

      const contacts = yield* JoinContactStore.pipe(
        Effect.provide(
          joinContactStoreLayer(() => cell).pipe(
            Layer.provide(
              InterestTokens.layer(Redacted.make("synthetic-secret"))
            )
          )
        )
      );

      const contact = {
        agentRef: "synthetic-agent",
        clientBucket: { ipHash: "synthetic-ip", uaHash: "synthetic-ua" },
        contactRef:
          yield* Schema.decodeEffect(ContactRefSchema)("synthetic-contact"),
        email: "synthetic@example.test",
        hold: false,
        score: 0,
        signals: [],
        state: "ready" as const,
        submissionId: "synthetic-submission",
        ticket: "synthetic-ticket",
      };

      yield* contacts.save(withPending(contact, "delivery"));
      yield* cell.alarm();
      expect(new Set(index.ids())).toEqual(new Set([contact.submissionId]));

      yield* contacts.setState(contact.submissionId, "accepted");
      yield* cell.alarm();
      expect(new Set(index.ids())).toEqual(new Set());
      expect(yield* contacts.read(contact.submissionId)).toBeUndefined();

      yield* contacts.save(withPending(contact, "erase"));
      yield* cell.alarm();
      expect(new Set(index.ids())).toEqual(new Set([contact.submissionId]));

      yield* contacts.erase(contact.submissionId);
      yield* cell.alarm();
      expect(new Set(index.ids())).toEqual(new Set([contact.submissionId]));
      yield* contacts.completeErasure(contact.submissionId);
      yield* cell.alarm();
      expect(new Set(index.ids())).toEqual(new Set());
      expect(yield* contacts.read(contact.submissionId)).toBeUndefined();
    })
);
