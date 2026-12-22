import type {
  ContactRef,
  IntakeAdapter,
  SealedRow,
} from "@rat-stack/core/intake";
import {
  IntakeApplications,
  IntakeApplicationsUnavailable,
  IntakeApplicationSchema,
  JoinContactStore,
} from "@rat-stack/core/join-interest";
import type {
  IntakeApplication,
  JoinContactUnreadable,
} from "@rat-stack/core/join-interest";
import { Effect, Layer, Logger, Schema } from "effect";

export interface IntakeReadStub {
  readonly intakeRead: () => Effect.Effect<{
    readonly key: string | undefined;
    readonly rows: readonly SealedRow[];
  }>;
}

export interface ApplicationHistory {
  readonly unseal: IntakeAdapter["unseal"];
  readonly vault: (actor: ContactRef) => IntakeReadStub;
}

export const applicationReadConcurrency = 8;

const readApplication = Effect.fnUntraced(function* readApplication(
  contacts: JoinContactStore["Service"],
  { unseal, vault }: ApplicationHistory,
  ids: () => Effect.Effect<readonly string[]>,
  submissionId: string
): Effect.fn.Return<
  IntakeApplication,
  IntakeApplicationsUnavailable | JoinContactUnreadable
> {
  const contact = yield* contacts.read(submissionId);

  if (contact === undefined) {
    if ((yield* ids()).includes(submissionId)) {
      return { reason: "erased", state: "erased", submissionId };
    }

    return {
      reason: "no answers: legacy browser signup or erased contact",
      state: "no-answers",
      submissionId,
    };
  }

  const sealed = yield* vault(contact.contactRef).intakeRead();

  if (sealed.key === undefined || sealed.rows.length === 0) {
    return { reason: "intake history missing", state: "held", submissionId };
  }

  const application = yield* unseal(sealed.rows, sealed.key);

  if (
    application.submissionId !== submissionId ||
    application.contactRef !== contact.contactRef
  ) {
    return yield* new IntakeApplicationsUnavailable({});
  }

  return yield* Schema.decodeEffect(IntakeApplicationSchema)({
    ...application,
    email: contact.email,
    state: contact.state === "accepted" ? "forwarded" : "held",
  }).pipe(
    // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Application decoding can contain decrypted contact data; the operator response stays opaque.
    Effect.mapError(() => new IntakeApplicationsUnavailable({}))
  );
});

const listApplications = Effect.fnUntraced(
  function* listApplications(
    ids: () => Effect.Effect<readonly string[]>,
    contacts: JoinContactStore["Service"],
    history: ApplicationHistory,
    submissionId?: string
  ) {
    const listed = submissionId === undefined ? yield* ids() : undefined;
    const submissions = listed ?? [submissionId ?? ""];
    const knownIds = listed === undefined ? ids : () => Effect.succeed(listed);

    return yield* Effect.forEach(
      [...new Set(submissions)],
      (id) =>
        readApplication(contacts, history, knownIds, id).pipe(
          Effect.catchTag("JoinContactUnreadable", () =>
            Effect.succeed({
              reason: "application unreadable",
              state: "unreadable",
              submissionId: id,
            } as const)
          )
        ),
      { concurrency: applicationReadConcurrency }
    );
  },
  Effect.withTracerEnabled(false),
  Effect.provide(Logger.layer([])),
  // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Application reads must not expose contact data or storage failures in operator responses.
  Effect.catchCause(() => Effect.fail(new IntakeApplicationsUnavailable({})))
);

export const intakeApplicationsLayer = (
  ids: () => Effect.Effect<readonly string[]>,
  history: ApplicationHistory
) =>
  Layer.effect(
    IntakeApplications,
    Effect.gen(function* makeApplicationsReader() {
      const contacts = yield* JoinContactStore;

      return {
        list: Effect.fnUntraced(function* list(submissionId?: string) {
          return yield* listApplications(ids, contacts, history, submissionId);
        }),
      };
    })
  );
