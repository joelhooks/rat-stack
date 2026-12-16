import { expect, it } from "@effect/vitest";
import { ContactRefSchema } from "@rat-stack/core/intake";
import { InterestTokens } from "@rat-stack/core/interest";
import { JoinContactStore, withPending } from "@rat-stack/core/join-interest";
import { Clock, Effect, Layer, Option, Redacted, Ref, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { TestClock } from "effect/testing";

import {
  memoryStorage,
  memoryIndex,
} from "../../../packages/core/test/fixtures/join-memory.js";
import { joinContactCell } from "../src/interest/join-contact-cell.js";
import { joinContactStoreLayer } from "../src/interest/join-contact-store.js";

const Command = Schema.Union([
  Schema.Struct({ erase: Schema.Boolean, kind: Schema.Literal("save") }),
  Schema.Struct({ kind: Schema.Literal("erase") }),
]);

interface CellModel {
  readonly erased: boolean;
  readonly marked: boolean;
  readonly sealed: string | undefined;
}

const step = (
  model: CellModel,
  command: typeof Command.Type,
  sealed: string
): CellModel => {
  if (command.kind === "erase") {
    return { erased: true, marked: model.marked, sealed: undefined };
  }

  if (model.erased || (model.marked && !command.erase)) {
    return model;
  }

  return { erased: false, marked: model.marked || command.erase, sealed };
};

it.effect.prop(
  "once a contact is marked for erase, only another erase save or the erase itself changes it",
  { commands: Arbitrary.schema(Schema.Array(Command)) },
  ({ commands }) =>
    Effect.gen(function* stickyErase() {
      const cell = joinContactCell(memoryStorage(), () => Effect.void);

      let model: CellModel = {
        erased: false,
        marked: false,
        sealed: undefined,
      };

      for (const [index, command] of commands.entries()) {
        const sealed = `sealed-${index}`;

        yield* command.kind === "erase"
          ? cell.joinErase("synthetic-submission")
          : cell.joinSave(sealed, {
              submissionId: "synthetic-submission",
              pending: command.erase ? "erase" : undefined,
              contactRef: "synthetic-contact",
              retentionDeadlineAt: undefined,
            });

        model = step(model, command, sealed);

        expect(yield* cell.joinRead()).toBe(model.sealed);
      }
    })
);

it.effect(
  "a delivery result read before an erase cannot overwrite the erase marker",
  () =>
    Effect.gen(function* setStateRace() {
      const cell = joinContactCell(memoryStorage(), () => Effect.void);

      const interleave = yield* Ref.make(Option.none<Effect.Effect<void>>());

      const contacts = yield* JoinContactStore.pipe(
        Effect.provide(
          joinContactStoreLayer(() => ({
            ...cell,
            joinReadSnapshot: () =>
              cell
                .joinReadSnapshot()
                .pipe(
                  Effect.tap(() =>
                    Ref.getAndSet(interleave, Option.none()).pipe(
                      Effect.flatMap((pending) =>
                        Option.getOrElse(pending, () => Effect.void)
                      )
                    )
                  )
                ),
          })).pipe(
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

      yield* Ref.set(
        interleave,
        Option.some(contacts.save(withPending(contact, "erase")))
      );

      yield* contacts.setState(contact.submissionId, "accepted");

      const after = yield* contacts.read(contact.submissionId);

      expect(after).toBeUndefined();
      expect((yield* contacts.readErasure(contact.submissionId))?.pending).toBe(
        "erase"
      );
    })
);

it.effect(
  "an index reply cannot acknowledge the clear created when retention falls due during the RPC",
  () =>
    Effect.gen(function* expiryDuringProjection() {
      const storage = memoryStorage();
      const index = memoryIndex();
      const id = "deadline-during-projection";

      const cell = joinContactCell(storage, (key, seq, wanted) =>
        index
          .apply(key, seq, wanted)
          .pipe(Effect.andThen(TestClock.adjust(500)))
      );

      yield* cell.joinSave("sealed", {
        submissionId: id,
        contactRef: id,
        pending: "delivery",
        retentionDeadlineAt: (yield* Clock.currentTimeMillis) + 500,
      });
      yield* cell.alarm();
      expect(index.ids()).toEqual([id]);
      expect(storage.entries.has("join-contact")).toBe(false);
      expect(storage.entries.get("join-index-outbox")).toEqual({
        seq: 2,
        ackedSeq: 0,
        wanted: false,
      });
      expect(storage.alarm).toBeGreaterThan(yield* Clock.currentTimeMillis);
      yield* cell.alarm();
      expect(index.ids()).toEqual([]);
      expect(storage.alarm).toBeUndefined();
    })
);

it.effect(
  "migration cannot overwrite a newer pending decision even if the sealed bytes and deadline match",
  () =>
    Effect.gen(function* migratedWhileReading() {
      const id = "legacy";
      const deadline = (yield* Clock.currentTimeMillis) + 5000;
      const storage = memoryStorage();
      storage.entries.set("join-contact", {
        sealed: "same",
        erase: false,
        retentionDeadlineAt: deadline,
      });
      const index = memoryIndex();
      const cell = joinContactCell(storage, index.apply);

      const snapshot = yield* Effect.fromNullishOr(
        yield* cell.joinReadSnapshot()
      );

      const options = {
        submissionId: id,
        contactRef: id,
        retentionDeadlineAt: deadline,
      };

      yield* cell.joinSave("same", { ...options, pending: "delivery" });
      yield* cell.joinSave("old", {
        ...options,
        pending: undefined,
        migration: { snapshot, finished: true },
      });
      yield* cell.alarm();
      expect(index.ids()).toEqual([id]);
      expect(yield* cell.joinRead()).toBe("same");
      expect(storage.alarm).toBe(deadline);
    })
);
