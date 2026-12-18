import { InterestTokens } from "@rat-stack/core/interest";
import {
  JOIN_CONTACT_RETENTION_MILLIS,
  JoinContactSchema,
  JoinContactStore,
  JoinContactUnreadable,
  withState,
  withPending,
} from "@rat-stack/core/join-interest";
import type {
  JoinContact,
  JoinContactState,
  JoinErasure,
  JoinRetentionGroup,
} from "@rat-stack/core/join-interest";
import { Clock, Effect, Layer, Option, Schema } from "effect";

import type { JoinSaveOptions, JoinSnapshot } from "./join-contact-cell.js";

export interface JoinContactStub {
  readonly joinSave: (
    sealed: string,
    options: JoinSaveOptions
  ) => Effect.Effect<void>;
  readonly joinInitializeGone: (id: string) => Effect.Effect<void>;
  readonly joinRead: () => Effect.Effect<string | undefined>;
  readonly joinReadSnapshot: () => Effect.Effect<JoinSnapshot | undefined>;
  readonly joinReadRetentionDeadline: () => Effect.Effect<number | undefined>;
  readonly joinErase: (id: string) => Effect.Effect<void>;
  readonly joinRequestErase: (
    id: string
  ) => Effect.Effect<JoinErasure | undefined>;
  readonly joinReadErasure: () => Effect.Effect<JoinErasure | undefined>;
  readonly joinCompleteErasure: (id: string) => Effect.Effect<void>;
  readonly joinReadHandoff: () => Effect.Effect<JoinErasure | undefined>;
  readonly joinMarkHandedToDrovr: (legacy?: boolean) => Effect.Effect<void>;
}

const SealedContact = Schema.Struct({
  data: Schema.String,
  iv: Schema.String,
});

const decodeSealedContact = Schema.decodeEffect(
  Schema.fromJsonString(SealedContact)
);

const decodeJoinContact = Schema.decodeEffect(
  Schema.fromJsonString(JoinContactSchema)
);

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const base64 = (bytes: Uint8Array) => btoa(String.fromCodePoint(...bytes));

const bytesOf = (value: string) =>
  Uint8Array.from(atob(value), (character) => character.codePointAt(0) ?? 0);

const retentionGroupFor = (contact: JoinContact): JoinRetentionGroup => {
  if (contact.pending === "erase") {
    return "erase";
  }

  if (contact.state === "accepted" || contact.state === "refused") {
    return "finished";
  }

  return contact.retentionDeadlineAt === undefined ? "pending" : "current";
};

export const joinContactStoreLayer = (
  stub: (submissionId: string) => JoinContactStub,
  note: (submissionId: string) => Effect.Effect<void> = () => Effect.void
) =>
  Layer.effect(
    JoinContactStore,
    Effect.gen(function* makeContactStore() {
      const tokens = yield* InterestTokens;

      const keyFor = Effect.fn("JoinContactStore.keyFor")(function* keyFor(
        submissionId: string
      ) {
        const digest = yield* tokens.digest("agent-contact-key", submissionId);

        const bytes = Uint8Array.from(digest.match(/.{2}/gu) ?? [], (byte) =>
          Number.parseInt(byte, 16)
        );

        return yield* Effect.promise(
          crypto.subtle.importKey.bind(
            crypto.subtle,
            "raw",
            bytes,
            "AES-GCM",
            false,
            ["encrypt", "decrypt"]
          )
        );
      });

      const persist = Effect.fn("JoinContactStore.save")(function* persist(
        contact: JoinContact,
        migration?: JoinSaveOptions["migration"]
      ) {
        const key = yield* keyFor(contact.submissionId);

        const iv = yield* Effect.sync(() =>
          crypto.getRandomValues(new Uint8Array(12))
        );

        const data = yield* Effect.promise(
          crypto.subtle.encrypt.bind(
            crypto.subtle,
            {
              additionalData: encoder.encode(contact.submissionId),
              iv,
              name: "AES-GCM",
            },
            key,
            encoder.encode(JSON.stringify(contact))
          )
        );

        yield* note(contact.submissionId);
        yield* stub(contact.submissionId).joinSave(
          JSON.stringify({
            data: base64(new Uint8Array(data)),
            iv: base64(iv),
          }),
          {
            submissionId: contact.submissionId,
            pending: contact.pending,
            retentionDeadlineAt: contact.retentionDeadlineAt,
            contactRef: contact.contactRef,
            migration,
          }
        );
      });

      const save = (contact: JoinContact) => persist(contact);

      const load = Effect.fn("JoinContactStore.load")(function* load(
        submissionId: string
      ) {
        const snapshot = yield* stub(submissionId).joinReadSnapshot();

        if (snapshot === undefined) {
          return snapshot;
        }

        const { sealed, retentionDeadlineAt } = snapshot;

        const envelope = yield* decodeSealedContact(sealed).pipe(
          Effect.mapError(
            // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Contact envelopes must expose only the fixed unreadable reason, never encrypted contact details.
            () => new JoinContactUnreadable({ reason: "contact unreadable" })
          )
        );

        const key = yield* keyFor(submissionId);

        const plaintext = yield* Effect.tryPromise({
          try: () =>
            crypto.subtle.decrypt(
              {
                additionalData: encoder.encode(submissionId),
                iv: bytesOf(envelope.iv),
                name: "AES-GCM",
              },
              key,
              bytesOf(envelope.data)
            ),
          catch: () =>
            new JoinContactUnreadable({ reason: "contact unreadable" }),
        });

        const decoded = yield* decodeJoinContact(
          decoder.decode(plaintext)
        ).pipe(
          Effect.mapError(
            // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Decrypted schema errors contain plaintext contact data and must never reach logs as a cause.
            () => new JoinContactUnreadable({ reason: "contact unreadable" })
          )
        );

        const contact = { ...decoded };
        delete contact.retentionDeadlineAt;

        return {
          snapshot,
          contact:
            retentionDeadlineAt === undefined
              ? contact
              : { ...contact, retentionDeadlineAt },
        };
      });

      const migrateRetention = Effect.fn("JoinContactStore.migrateRetention")(
        function* migrateRetention(
          submissionId: string,
          dryRun: boolean
        ): Effect.fn.Return<JoinRetentionGroup> {
          const loaded = yield* load(submissionId).pipe(
            Effect.map(Option.some),
            Effect.catchTag("JoinContactUnreadable", () =>
              Effect.succeed(Option.none())
            )
          );

          if (Option.isNone(loaded)) {
            return "unreadable";
          }

          if (loaded.value === undefined) {
            if (!dryRun) {
              yield* stub(submissionId).joinInitializeGone(submissionId);
            }

            return "gone";
          }

          const { contact, snapshot } = loaded.value;
          const group = retentionGroupFor(contact);

          if (
            dryRun ||
            (group === "current" && snapshot.initialized !== false)
          ) {
            return group;
          }

          const retentionDeadlineAt =
            (yield* Clock.currentTimeMillis) + JOIN_CONTACT_RETENTION_MILLIS;

          const migrated = {
            ...contact,
            retentionDeadlineAt:
              contact.retentionDeadlineAt ?? retentionDeadlineAt,
          };

          const held = migrated.hold || migrated.state === "held";
          yield* persist(
            group === "pending" && !held
              ? withPending(withState(migrated, "ready"), "delivery")
              : migrated,
            { snapshot, finished: group === "finished" }
          );

          return group;
        }
      );

      const read = (submissionId: string) =>
        migrateRetention(submissionId, false).pipe(
          Effect.flatMap((group) =>
            group === "current" || group === "pending" || group === "unreadable"
              ? load(submissionId).pipe(Effect.map((row) => row?.contact))
              : Effect.undefined
          )
        );

      return {
        migrateRetention,
        erase: Effect.fn("JoinContactStore.erase")(function* erase(
          submissionId: string
        ) {
          yield* stub(submissionId).joinErase(submissionId);
        }),
        requestErase: Effect.fn("JoinContactStore.requestErase")(
          function* requestErase(submissionId: string) {
            yield* read(submissionId).pipe(
              Effect.catchTag("JoinContactUnreadable", () => Effect.undefined)
            );

            const marker = yield* stub(submissionId)
              .joinRequestErase(submissionId)
              .pipe(
                Effect.catchCause((cause) =>
                  stub(submissionId)
                    .joinReadErasure()
                    .pipe(
                      Effect.flatMap((durable) =>
                        durable === undefined
                          ? Effect.failCause(cause)
                          : Effect.succeed(durable)
                      )
                    )
                )
              );

            return marker;
          }
        ),
        readHandoff: Effect.fn("JoinContactStore.readHandoff")(
          (submissionId: string) => stub(submissionId).joinReadHandoff()
        ),
        readErasure: Effect.fn("JoinContactStore.readErasure")(
          (submissionId: string) => stub(submissionId).joinReadErasure()
        ),
        completeErasure: Effect.fn("JoinContactStore.completeErasure")(
          (submissionId: string) =>
            stub(submissionId).joinCompleteErasure(submissionId)
        ),
        markHandedToDrovr: Effect.fn("JoinContactStore.markHandedToDrovr")(
          (submissionId: string) => stub(submissionId).joinMarkHandedToDrovr()
        ),
        read,
        save,
        setState: Effect.fn("JoinContactStore.setState")(function* setState(
          submissionId: string,
          state: JoinContactState
        ) {
          const contact = yield* read(submissionId);

          if (contact !== undefined) {
            yield* save(withState(contact, state));
          }
        }),
      };
    })
  );
