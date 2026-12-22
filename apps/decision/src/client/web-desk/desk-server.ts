import { AlreadyClosed } from "@rat-stack/decision-domain/already-closed.rejection";
import { ChoicesChanged } from "@rat-stack/decision-domain/choices-changed.rejection";
import { GuardRequired } from "@rat-stack/decision-domain/guard-required.rejection";
import { Incomplete } from "@rat-stack/decision-domain/incomplete.rejection";
import { NotFound } from "@rat-stack/decision-domain/not-found.rejection";
import { SpecificsChanged } from "@rat-stack/decision-domain/specifics-changed.rejection";
import { SubmissionConflict } from "@rat-stack/decision-domain/submission-conflict.rejection";
import { Unauthorized } from "@rat-stack/decision-domain/unauthorized.rejection";
import { UndoTooLate } from "@rat-stack/decision-domain/undo-too-late.rejection";
import {
  AnswerInput,
  Bucket,
  BulletinRecord,
  CardRecord,
  PersonTap,
  SubmissionKey,
  Timestamp,
} from "@rat-stack/decision-domain/values";
import { Context, Effect, Layer, Option, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { LinkLost } from "./link-lost.ts";
import { SignInNeeded } from "./sign-in-needed.ts";

export const PersonAction = Schema.TaggedUnion({
  SubmitDecision: { ...AnswerInput.fields, provenance: PersonTap },
  UndoDecision: { submissionKey: SubmissionKey },
  SnoozeDecision: { snoozedUntil: Timestamp },
  RetierDecision: { bucket: Bucket },
  AckBulletin: {},
});

const Refusal = Schema.Union([
  AlreadyClosed,
  ChoicesChanged,
  GuardRequired,
  Incomplete,
  NotFound,
  SpecificsChanged,
  SubmissionConflict,
  Unauthorized,
  UndoTooLate,
]);

export const RefusalReason = Schema.Literals([
  "AlreadyClosed",
  "ChoicesChanged",
  "GuardRequired",
  "Incomplete",
  "NotFound",
  "SpecificsChanged",
  "SubmissionConflict",
  "Unauthorized",
  "UndoTooLate",
]);

export const Outcome = Schema.TaggedUnion({
  CardSaved: { record: CardRecord },
  BulletinSaved: {},
  Refused: {
    reason: RefusalReason,
    record: Schema.NullOr(CardRecord),
  },
  SignedOut: {},
  Unconfirmed: {},
});

export type OutcomeValue = typeof Outcome.Type;

export interface DeskServerService {
  readonly act: (
    target: string,
    action: typeof PersonAction.Type
  ) => Effect.Effect<OutcomeValue>;
  readonly ticket: Effect.Effect<string, LinkLost | SignInNeeded>;
}

const decodeTicket = Schema.decodeUnknownEffect(
  Schema.Struct({ ticket: Schema.NonEmptyString })
);

const decodeCardReply = Schema.decodeUnknownOption(
  Schema.toCodecJson(
    Schema.Struct({ reply: Schema.Struct({ record: CardRecord }) })
  )
);

const decodeBulletinReply = Schema.decodeUnknownOption(
  Schema.toCodecJson(
    Schema.Struct({ reply: Schema.Struct({ bulletin: BulletinRecord }) })
  )
);

const decodeRefusal = Schema.decodeUnknownOption(Schema.toCodecJson(Refusal));

interface Reply {
  readonly status: number;
  readonly body: unknown;
}

const signInStatuses: ReadonlySet<number> = new Set([0, 401, 403]);

const readOutcome = ({ body, status }: Reply): OutcomeValue => {
  const refusal = decodeRefusal(body);

  if (Option.isSome(refusal)) {
    const { _tag: reason, record } = refusal.value;

    return Outcome.cases.Refused.make({ reason, record });
  }

  if (signInStatuses.has(status)) {
    return Outcome.cases.SignedOut.make({});
  }

  return decodeCardReply(body).pipe(
    Option.map(({ reply }) => Outcome.cases.CardSaved.make(reply)),
    Option.orElse(() =>
      decodeBulletinReply(body).pipe(
        Option.map(() => Outcome.cases.BulletinSaved.make({}))
      )
    ),
    Option.getOrElse(() => Outcome.cases.Unconfirmed.make({}))
  );
};

const encodeAction = Schema.encodeEffect(PersonAction);

export class DeskServer extends Context.Service<
  DeskServer,
  DeskServerService
>()("@rat-stack/decision-server/client/web-desk/desk-server/DeskServer") {
  static readonly layer = Layer.effect(
    DeskServer,
    Effect.gen(function* deskServer() {
      const http = yield* HttpClient.HttpClient;

      const post = Effect.fnUntraced(function* post(
        path: string,
        body: { readonly target?: string; readonly input?: unknown }
      ) {
        const { json, status } = yield* http.execute(
          HttpClientRequest.post(path).pipe(
            HttpClientRequest.bodyJsonUnsafe(body)
          )
        );

        return {
          status,
          body: yield* json.pipe(Effect.orElseSucceed(() => null)),
        };
      });

      return {
        act: Effect.fn("DeskServer.act")(
          function* act(target, action) {
            const { _tag: name, ...input } = yield* encodeAction(action);
            const reply = yield* post(`/person/${name}`, { target, input });

            return readOutcome(reply);
          },
          Effect.orElseSucceed(() => Outcome.cases.Unconfirmed.make({}))
        ),
        ticket: Effect.gen(function* ticket() {
          const { body, status } = yield* post("/ws-ticket", {}).pipe(
            Effect.mapError((cause) => new LinkLost({ cause }))
          );

          if (signInStatuses.has(status)) {
            return yield* new SignInNeeded();
          }

          const issued = yield* decodeTicket(body).pipe(
            Effect.mapError((cause) => new LinkLost({ cause }))
          );

          return issued.ticket;
        }).pipe(Effect.withSpan("DeskServer.ticket")),
      };
    })
  );
}
