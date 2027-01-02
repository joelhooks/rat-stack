import * as Domain from "@alchemy.run/domain";
import { Effect, Predicate, Schema as S } from "effect";
import * as Rpc from "effect/rpc/Rpc";

import { RequireCaller } from "./require-caller.ts";
import {
  Answer,
  Approval,
  CheckResult,
  Zone,
  Mail,
  Destination,
  ExactText,
  Key,
  Notice,
  Prepared,
  Refused,
  Text,
  Version,
  Withdrawal,
} from "./values.ts";

export const Change = S.TaggedUnion({
  Written: { version: Version },
  Targeted: { destination: Destination },
  Started: { attempt: Key },
  Failed: { reasons: S.Array(Key) },
  Checked: { prepared: Prepared },
  Signed: { approval: Approval },
  Released: { reason: Key, withdrawal: S.optionalKey(Withdrawal) },
  Claimed: {},
  Waiting: { reason: Key },
  Accepted: {},
  Discarded: {},
  Restored: {},
});

export type ChangeValue = typeof Change.Type;

export const DraftChanged = Domain.Event("DraftChanged", {
  change: Change,
  notice: S.NullOr(Notice),
});

const base = {
  target: Key,
  middleware: [RequireCaller],
  events: [DraftChanged],
  rejects: [Refused],
  reply: { revision: S.Natural, phase: Key, version: S.Natural },
} as const;

const version = { version: S.Natural };

const revise = { ...version, endsApproval: S.optionalKey(S.Boolean) };

export const CreateDraft = Domain.Command("CreateDraft", {
  ...base,
  input: { text: ExactText },
});

export const EditDraft = Domain.Command("EditDraft", {
  ...base,
  input: { ...revise, text: ExactText },
});

export const Prepare = Domain.Command("Prepare", { ...base, input: version });

export const Discard = Domain.Command("Discard", { ...base, input: revise });

export const Restore = Domain.Command("Restore", { ...base, input: version });

export const SetDestination = Domain.Command("SetDestination", {
  ...base,
  input: { destination: Destination },
});

export const RecordChecks = Domain.Command("RecordChecks", {
  ...base,
  input: { ...version, attempt: Key, result: CheckResult },
});

export const Approve = Domain.Command("Approve", {
  ...base,
  reply: { ...base.reply, due: S.Natural },
  input: {
    ...version,
    revision: S.Natural,
    checksum: Key,
    due: S.Natural,
    zone: Zone,
  },
});

export const TakeBackApproval = Domain.Command("TakeBackApproval", {
  ...base,
  input: { revision: S.Natural, checksum: Key },
  reply: { ...base.reply, message: Key },
});

export const HandOver = Domain.Command("HandOver", {
  ...base,
  input: { key: Key },
});

export const RecordHandover = Domain.Command("RecordHandover", {
  ...base,
  input: {
    key: Key,
    answer: Answer,
    lookupStarted: S.NullOr(S.Natural),
    reason: S.optionalKey(Key),
  },
});

export const commands = [
  CreateDraft,
  EditDraft,
  Prepare,
  Discard,
  Restore,
  SetDestination,
  RecordChecks,
  Approve,
  TakeBackApproval,
  HandOver,
  RecordHandover,
] as const;

const isFields = (value: typeof S.Unknown.Type): value is S.Struct.Fields =>
  Predicate.isObject(value) && Object.values(value).every(S.isSchema);

const fieldsOf = (schema: typeof S.Unknown.Type): S.Struct.Fields => {
  if (Predicate.hasProperty(schema, "fields") && isFields(schema.fields)) {
    return schema.fields;
  }

  throw new Error("Expected a Domain RPC struct");
};

const exact = (fields: S.Struct.Fields) =>
  S.StructWithRest(S.Struct(fields), [
    S.Record(S.String, S.UndefinedOr(S.Unknown)),
  ]).check(
    S.makeFilter((value) => {
      const extra = Object.keys(value).find((k) => !Object.hasOwn(fields, k));

      return extra === undefined || `Unexpected field ${extra}`;
    })
  );

export const closePayload = (
  entry: { readonly rpc: Rpc.Any },
  needsId = false
) => {
  const { rpc } = entry;

  if (!Rpc.isRpc(rpc)) {
    throw new Error("Expected a Domain RPC");
  }

  const fields = fieldsOf(rpc.payloadSchema);
  const { input } = fields;

  if (!input) {
    throw new Error("Missing Domain input");
  }

  const commandFields = { ...fields };

  if (needsId) {
    commandFields.commandId = Key;
  }

  if (Predicate.hasProperty(input, "fields")) {
    const nested = { ...fieldsOf(input) };

    if (entry === SetDestination) {
      nested.destination = exact(Destination.fields).check(
        S.makeFilter(
          (d) => Number(d.min) <= Number(d.max) || "Minimum exceeds maximum"
        )
      );
    }

    if (entry === RecordChecks) {
      nested.result = S.Union([
        exact({ ...CheckResult.cases.Passed.fields, mail: exact(Mail.fields) }),
        exact(CheckResult.cases.Failed.fields),
      ]);
    }

    commandFields.input = exact(nested);
  }

  const payload = exact(commandFields);

  Object.assign(entry, { rpc: rpc.setPayload(payload) });
};

for (const command of commands) {
  closePayload(command, command === Approve || command === TakeBackApproval);
}

export const Command = S.Union(commands);

export type CommandValue = typeof Command.Type;

const decode = S.decodeUnknownEffect(Command, { onExcessProperty: "error" });

const decodeText = S.decodeUnknownEffect(Text, { onExcessProperty: "error" });

export const decodeCommand = Effect.fn("BroadcastDrafts.decodeCommand")(
  function* decodeCommand(raw: typeof S.Unknown.Type) {
    if (Predicate.hasProperty(raw, "text")) {
      yield* decodeText(raw.text);
    }

    return yield* decode(raw);
  }
);

export const writes = [
  "CreateDraft",
  "EditDraft",
  "Prepare",
  "Discard",
  "Restore",
] as const;

export const approvals = ["Approve", "TakeBackApproval"] as const;

export const system = [
  "SetDestination",
  "RecordChecks",
  "HandOver",
  "RecordHandover",
] as const;
