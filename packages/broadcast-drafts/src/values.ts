import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option, Schema as S } from "effect";
import * as Digest from "effect/crypto/Digest";

export const Key = S.NonEmptyString;

export const Zone = Key.check(
  S.makeFilter(
    (zone) =>
      (!/^[+-]/u.test(zone) && Option.isSome(DateTime.zoneMakeNamed(zone))) ||
      "Expected a named time zone"
  )
);

export const Text = S.Struct({
  subject: S.String,
  preview: S.String,
  body: S.String,
  label: S.String,
});

export type TextValue = typeof Text.Type;

export const ExactText = S.StructWithRest(Text, [
  S.Record(S.String, S.Unknown),
]).check(
  S.makeFilter((value) => {
    const field = Object.keys(value).find(
      (k) => !Object.hasOwn(Text.fields, k)
    );

    return (
      field === undefined ||
      `Unexpected field ${field}; supply only subject, preview, body and label`
    );
  })
);

export const Mail = S.Struct({
  subject: S.String,
  preview: S.String,
  html: S.String,
  plain: S.String,
});

export type MailValue = typeof Mail.Type;

export const Destination = S.Struct({
  reference: Key,
  name: Key,
  min: S.Natural,
  max: S.Natural,
}).check(S.makeFilter((d) => d.min <= d.max || "Minimum exceeds maximum"));

export type DestinationValue = typeof Destination.Type;

export const Live = S.Struct({
  destination: Destination,
  count: S.Natural,
  mail: Mail,
});

export type LiveValue = typeof Live.Type;

export const Actor = S.TaggedUnion({
  Reader: { id: Key },
  Writer: { id: Key },
  Person: { id: Key, channel: Key },
  App: { id: Key },
});

export type ActorValue = typeof Actor.Type;

export const Refused = Domain.Rejection("DraftRefused", {
  reason: Key,
  current: S.Natural,
});

export const Prepared = S.Struct({
  mail: Mail,
  checksum: Key,
  count: S.Natural,
});

export type PreparedValue = typeof Prepared.Type;

export const Approval = S.Struct({
  revision: S.Natural,
  key: Key,
  person: Key,
  channel: Key,
  version: S.Natural,
  checksum: Key,
  due: S.Natural,
  deadline: S.Natural,
  zone: Key,
});

export type ApprovalValue = typeof Approval.Type;

export const Request = S.Struct({
  ...Approval.fields,
  mail: Mail,
  destination: Destination,
});

export type RequestValue = typeof Request.Type;

export const CheckResult = S.TaggedUnion({
  Passed: { mail: Mail, count: S.Natural },
  Failed: { reasons: S.NonEmptyArray(Key) },
});

export type CheckResultValue = typeof CheckResult.Type;

export const Answer = S.Literals(["accepted", "refused", "silent", "unknown"]);

export type AnswerValue = typeof Answer.Type;

export const Notice = S.Struct({
  channel: Key,
  reason: Key,
  by: Key,
});

export type NoticeValue = typeof Notice.Type;

export const Version = S.Struct({ text: Text, source: S.NullOr(Key) });

export const Withdrawal = S.Struct({ by: Key, at: S.Natural });

export type WithdrawalValue = typeof Withdrawal.Type;

export const Stage = S.TaggedUnion({
  Empty: {},
  Editing: { reasons: S.Array(Key) },
  Preparing: { attempt: Key },
  Ready: {
    prepared: Prepared,
    reason: S.NullOr(Key),
    withdrawal: S.NullOr(Withdrawal),
  },
  Approved: { prepared: Prepared, approval: Approval, reason: S.NullOr(Key) },
  HandingOver: { request: Request, count: S.Natural, reasons: S.Array(Key) },
  HandedOver: { request: Request },
  Discarded: {},
});

export const State = S.Struct({
  cards: S.Array(S.Struct({ revision: S.Natural, checksum: Key })),
  versions: S.Array(Version),
  destination: S.NullOr(Destination),
  stage: Stage,
  revision: S.Natural,
});

export type StateValue = typeof State.Type;

export const initial: StateValue = {
  cards: [],
  versions: [],
  destination: null,
  stage: Stage.cases.Empty.make({}),
  revision: 0,
};

export const checksum = Effect.fn("BroadcastDrafts.checksum")(
  function* checksum(id: string, mail: MailValue, d: DestinationValue) {
    const digest = yield* Digest.Digest;

    const bytes = new TextEncoder().encode(
      JSON.stringify([
        "broadcast/v2",
        id,
        mail.subject,
        mail.preview,
        mail.html,
        mail.plain,
        d.reference,
        d.name,
        d.min,
        d.max,
      ])
    );

    return yield* digest.digestHex(Digest.sha256, bytes);
  },
  Effect.provide(Digest.layerWebCrypto)
);

export const tolerance = 1_800_000;

export const problem = Effect.fnUntraced(function* problem(
  id: string,
  approval: ApprovalValue,
  live: LiveValue | null,
  now: number
) {
  if (now > approval.deadline) {
    return "Approval expired";
  }

  if (!live) {
    return "Missing live checks";
  }

  if (
    (yield* checksum(id, live.mail, live.destination)) !== approval.checksum
  ) {
    return "Mail or destination changed";
  }

  if (live.count < live.destination.min) {
    return "Too few recipients";
  }

  if (live.count > live.destination.max) {
    return "Too many recipients";
  }

  return null;
});
