import type { SendResult, StoredEvent } from "@alchemy.run/domain/Platform";
import { Context, Effect, Schema } from "effect";

import { bounded } from "./limits.ts";
import { Live, Mail } from "./values.ts";
import type {
  ActorValue,
  AnswerValue,
  CheckResultValue,
  DestinationValue,
  LiveValue,
  MailValue,
  NoticeValue,
  PreparedValue,
  RequestValue,
  TextValue,
  WithdrawalValue,
} from "./values.ts";

export interface Snapshot {
  readonly state: unknown;
  readonly version: number;
}

export interface Receipt {
  readonly fingerprint: string;
  readonly result: SendResult;
}

export interface Commit extends Snapshot, Receipt {
  readonly events: readonly StoredEvent[];
}

export interface Storage {
  readonly now: Effect.Effect<number>;
  readonly ids: Effect.Effect<readonly string[]>;
  readonly read: (id: string) => Effect.Effect<Snapshot>;
  readonly history: (id: string) => Effect.Effect<readonly StoredEvent[]>;
  readonly transact: (
    id: string,
    commandId: string,
    decide: (
      snapshot: Snapshot,
      previous: Receipt | undefined
    ) => Effect.Effect<Commit | SendResult>
  ) => Effect.Effect<SendResult>;
  readonly pending: Effect.Effect<
    readonly { readonly id: string; readonly event: StoredEvent }[]
  >;
  readonly acknowledge: (id: string, seq: number) => Effect.Effect<void>;
}

export class DraftStorage extends Context.Service<DraftStorage, Storage>()(
  "@rat-stack/broadcast-drafts/ports/DraftStorage"
) {}

export interface Checks {
  readonly prepare: (
    text: TextValue,
    destination: DestinationValue
  ) => Effect.Effect<CheckResultValue>;
  readonly current: (stored: MailValue) => Effect.Effect<MailValue>;
}

export interface AskForApproval {
  readonly ask: (card: {
    readonly id: string;
    readonly revision: number;
    readonly version: number;
    readonly prepared: PreparedValue;
    readonly withdrawal: WithdrawalValue | null;
    readonly destination: DestinationValue;
    readonly delivery: string;
  }) => Effect.Effect<void>;
  readonly notify: (
    id: string,
    seq: number,
    notice: NoticeValue & { readonly recipients: readonly string[] }
  ) => Effect.Effect<"delivered" | "fallback">;
}

export interface Sender {
  readonly lookup: (
    key: string,
    deadline: number
  ) => Effect.Effect<AnswerValue>;
  readonly offer: (
    request: RequestValue
  ) => Effect.Effect<Exclude<AnswerValue, "unknown">>;
}

export const portContract = {
  failure:
    "Fail on an unreadable dependency. An empty approver list means nobody. Notify the channel fallback when recipients is empty.",
  sender:
    "Serialize each key. Store every refusal and acceptance under the same lock before answering. Check due, deadline and audience inside the transaction. Replay the decision; refuse conflicting content. Undecided or unable to persist means silent, never unknown. Clock difference plus deadline-check to lookup visibility must be under five minutes.",
} as const;

export interface Ports {
  readonly checks: Checks;
  readonly destination: (id: string) => Effect.Effect<Omit<LiveValue, "mail">>;
  readonly approvers: (channel: string) => Effect.Effect<readonly string[]>;
  readonly source: (
    id: string,
    actor: ActorValue
  ) => Effect.Effect<string | null>;
  readonly approval: AskForApproval;
  readonly sender: Sender;
}

const validateLive = Schema.decodeUnknownEffect(Live);

const validateMail = Schema.decodeUnknownEffect(Mail);

export const current = Effect.fn("BroadcastDrafts.current")(function* current(
  ports: Ports,
  id: string,
  stored: MailValue
) {
  const mail = yield* bounded(
    Effect.suspend(() => ports.checks.current(structuredClone(stored)))
  ).pipe(
    Effect.flatMap(validateMail),
    Effect.catchCause(() => Effect.fail("Mail check unavailable"))
  );

  return yield* bounded(Effect.suspend(() => ports.destination(id))).pipe(
    Effect.flatMap((result) => validateLive({ ...result, mail })),
    Effect.catchCause(() => Effect.fail("Destination unavailable"))
  );
});
