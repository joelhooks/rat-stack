import type { SendResult, StoredEvent } from "@alchemy.run/domain/Platform";
import { Context, Effect, Schema } from "effect";

import { Live } from "./values.ts";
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
    readonly destination: DestinationValue;
    readonly delivery: string;
  }) => Effect.Effect<void>;
  readonly notify: (
    id: string,
    seq: number,
    notice: NoticeValue
  ) => Effect.Effect<void>;
}

export interface Sender {
  readonly lookup: (key: string) => Effect.Effect<AnswerValue>;
  readonly offer: (
    request: RequestValue
  ) => Effect.Effect<Exclude<AnswerValue, "unknown">>;
}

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

export const current = Effect.fn("BroadcastDrafts.current")(function* current(
  ports: Ports,
  id: string,
  stored: MailValue
) {
  const mail = yield* ports.checks.current(structuredClone(stored));

  return yield* validateLive({ ...(yield* ports.destination(id)), mail }).pipe(
    Effect.orDie
  );
});
