import * as Domain from "@alchemy.run/domain";
import { Effect, Predicate, Schema as S } from "effect";

import { RequireCaller } from "./require-caller.ts";
import {
  Answer,
  Approval,
  CheckResult,
  Destination,
  ExactText,
  Key,
  Notice,
  Prepared,
  Refused,
  Text,
  Version,
} from "./values.ts";

export const Change = S.TaggedUnion({
  Written: { version: Version },
  Targeted: { destination: Destination },
  Started: { attempt: Key },
  Failed: { reasons: S.Array(Key) },
  Checked: { prepared: Prepared },
  Signed: { approval: Approval },
  Released: { reason: Key },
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
  input: {
    ...version,
    revision: S.Natural,
    checksum: Key,
    due: S.NullOr(S.Natural),
    zone: Key,
  },
});

export const TakeBackApproval = Domain.Command("TakeBackApproval", {
  ...base,
  input: { key: Key },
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
