import * as Domain from "@alchemy.run/domain";
import { Layer, Schema } from "effect";

import {
  DeliveryReceipt,
  DeliveryRequest,
  Desk,
  Duration,
  Identifier,
  Message,
  Timestamp,
  Token,
} from "./ports.ts";
import {
  dedupeKey,
  matchesSelector,
  matchesSender,
  sourceIsStale,
} from "./rules.ts";

const StreamId = Schema.Literal("mailwatch").pipe(
  Schema.brand("Mailwatch/Roster")
);

export const roster = StreamId.make("mailwatch");

export const WatchId = Identifier;

export const Watch = Schema.Struct({
  id: WatchId,
  owner: Desk,
  senders: Schema.Array(Identifier).check(Schema.isMinLength(1)),
  excludeSenders: Schema.optionalKey(Schema.Array(Identifier)),
  subjectTerms: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  bodyTerms: Schema.optionalKey(Schema.NonEmptyArray(Schema.NonEmptyString)),
  sources: Schema.Array(Identifier).check(
    Schema.isMinLength(1),
    Schema.isUnique()
  ),
  staleAfterMs: Schema.optionalKey(Duration),
  overlapMs: Schema.optionalKey(Schema.Natural),
  replyWithinMs: Schema.optionalKey(Duration),
});

export class SourceStale extends Schema.TaggedError<
  SourceStale,
  { readonly brand: unique symbol }
>()("SourceStale", {
  syncedAt: Schema.NullOr(Timestamp),
  account: Identifier,
}) {
  override get message() {
    return `${this._tag}: Mailbox source is stale. Check the mirror sync before treating silence as no new mail.`;
  }
}

export const InboundNotice = Schema.TaggedStruct("Inbound", {
  messageId: Identifier,
  threadId: Identifier,
});

const RecoveredNotice = Schema.TaggedStruct("SourceRecovered", {});

export const UnansweredNotice = Schema.TaggedStruct("Unanswered", {
  messageId: Identifier,
  threadId: Identifier,
});

const Notice = Schema.Union([
  InboundNotice,
  SourceStale,
  RecoveredNotice,
  UnansweredNotice,
]);

export const Fire = Schema.Struct({
  account: Identifier,
  request: DeliveryRequest,
  notice: Notice,
});

export const Candidate = Schema.Struct({
  account: Identifier,
  messageId: Identifier,
  threadId: Identifier,
  date: Timestamp,
  from: Schema.optionalKey(Schema.String),
  invite: Schema.optionalKey(Schema.Boolean),
});

export const BackstopFinding = Schema.Struct({
  messageId: Identifier,
  answered: Schema.Boolean,
});

const InboundMetadata = Schema.Struct({
  messageId: Message.fields.messageId,
  threadId: Message.fields.threadId,
  date: Message.fields.date,
  from: Message.fields.from,
  direction: Message.fields.direction,
  subject: Message.fields.subject,
  invite: Message.fields.invite,
});

export const candidateFor = (
  account: string,
  { date, messageId, threadId, from, invite }: typeof InboundMetadata.Type
): typeof Candidate.Type => ({
  account,
  date,
  messageId,
  threadId,
  from,
  invite: invite ?? false,
});

export const isBackstopCandidate = ({ invite }: typeof Candidate.Type) =>
  invite !== true;

const AccountState = Schema.Struct({
  account: Identifier,
  cursor: Token,
  stagedCursor: Schema.NullOr(Token),
  stale: Schema.Boolean,
});

const SenderlessIds = Schema.optionalKey(Schema.Array(Identifier));

export const AccountBaseline = Schema.Struct({
  account: Identifier,
  cursor: Token,
  candidates: Schema.Array(Candidate),
  senderlessIds: SenderlessIds,
});

export const WatchState = Schema.Struct({
  watch: Watch,
  active: Schema.Boolean,
  accounts: Schema.Array(AccountState),
  revision: Schema.Natural,
  seen: Schema.Array(Identifier),
  pending: Schema.Array(Fire),
  candidates: Schema.Array(Candidate),
});

const RosterState = Schema.Struct({ watches: Schema.Array(WatchState) });

const findWatch = (state: typeof RosterState.Type, id: string) =>
  state.watches.find((entry) => entry.watch.id === id);

export const findAccount = (entry: typeof WatchState.Type, account: string) =>
  entry.accounts.find((source) => source.account === account);

const replaceAccount = (
  entry: typeof WatchState.Type,
  account: string,
  update: (source: typeof AccountState.Type) => typeof AccountState.Type
): typeof WatchState.Type => ({
  ...entry,
  accounts: entry.accounts.map((source) =>
    source.account === account ? update(source) : source
  ),
});

const isBusy = (entry: typeof WatchState.Type) =>
  entry.pending.length > 0 ||
  entry.accounts.some(({ stagedCursor }) => stagedCursor !== null);

const replace = (
  state: typeof RosterState.Type,
  id: string,
  update: (entry: typeof WatchState.Type) => typeof WatchState.Type
): typeof RosterState.Type => ({
  watches: state.watches.map((entry) =>
    entry.watch.id === id
      ? { ...update(entry), revision: entry.revision + 1 }
      : entry
  ),
});

export const unseenInbound = (
  watch: typeof Watch.Type,
  messages: readonly (typeof InboundMetadata.Type)[],
  seen: ReadonlySet<string>
) => {
  const senders = new Set(watch.senders.map((sender) => sender.toLowerCase()));

  const excluded = new Set(
    watch.excludeSenders?.map((sender) => sender.toLowerCase())
  );

  return messages.filter(
    (message) =>
      !seen.has(dedupeKey(message)) && matchesSender(message, senders, excluded)
  );
};

export const selectInbound = (
  watch: typeof Watch.Type,
  messages: readonly (typeof InboundMetadata.Type)[],
  seen: ReadonlySet<string>,
  bodyMatches: readonly string[]
) => {
  const terms = watch.subjectTerms?.map((term) => term.toLowerCase());
  const matchingBodies = new Set(bodyMatches);
  const selected = new Map<string, typeof InboundMetadata.Type>();

  for (const message of unseenInbound(watch, messages, seen)) {
    const key = dedupeKey(message);
    const noTerms = terms === undefined && watch.bodyTerms === undefined;
    const subject = message.subject.toLowerCase();

    if (
      !selected.has(key) &&
      (noTerms ||
        terms?.some((term) => subject.includes(term)) === true ||
        (watch.bodyTerms !== undefined && matchingBodies.has(key)))
    ) {
      selected.set(key, message);
    }
  }

  return [...selected.values()];
};

export const unseenSenderlessIds = (
  messages: readonly (typeof InboundMetadata.Type)[],
  seen: ReadonlySet<string>
) => [
  ...new Set(
    messages.flatMap(({ from, messageId }) =>
      from === "" && !seen.has(messageId) ? [messageId] : []
    )
  ),
];

const summaries = {
  Inbound: "New inbound message from a watched sender",
  SourceStale: "Mailbox source stale; check mirror sync",
  SourceRecovered: "Mailbox source recovered",
  Unanswered: "Watched message missed its reply deadline",
} as const;

export const fireFor = (
  watch: typeof Watch.Type,
  account: string,
  notice: typeof Notice.Type,
  sequence: number
): typeof Fire.Type => ({
  account,
  notice,
  request: {
    to: watch.owner,
    fireId: JSON.stringify([
      watch.id,
      notice._tag,
      "messageId" in notice ? notice.messageId : [account, sequence],
    ]),
    summary: summaries[notice._tag],
    refs:
      "messageId" in notice
        ? [notice.messageId, notice.threadId, account]
        : [account],
  },
});

export const staleThreshold = (watch: typeof Watch.Type) =>
  watch.staleAfterMs ?? 7_200_000;

export const overlapWindow = (watch: typeof Watch.Type) =>
  watch.overlapMs ?? staleThreshold(watch) * 2;

export const WatchBusy = Domain.Rejection("WatchBusy", {});

export const WatchChanged = Domain.Rejection("WatchChanged", {});

const WatchArmed = Domain.Event("WatchArmed", {
  watch: Watch,
  baselines: Schema.Array(AccountBaseline),
});

const WatchDisarmed = Domain.Event("WatchDisarmed", { id: WatchId });

const FreshnessObserved = Domain.Event("FreshnessObserved", {
  id: WatchId,
  account: Identifier,
  stale: Schema.Boolean,
  fire: Fire,
});

const PageStaged = Domain.Event("PageStaged", {
  id: WatchId,
  account: Identifier,
  next: Token,
  fires: Schema.Array(Fire),
  candidates: Schema.Array(Candidate),
  senderlessIds: SenderlessIds,
});

const BackstopChecked = Domain.Event("BackstopChecked", {
  id: WatchId,
  closed: Schema.Array(Identifier),
  fires: Schema.Array(Fire),
});

const FireConfirmed = Domain.Event("FireConfirmed", {
  id: WatchId,
  fireId: Schema.NonEmptyString,
  receipt: DeliveryReceipt,
});

const CursorAdvanced = Domain.Event("CursorAdvanced", {
  id: WatchId,
  account: Identifier,
  next: Token,
});

const WatchVersion = {
  id: WatchId,
  account: Identifier,
  revision: Schema.Natural,
};

export const ArmWatch = Domain.Command("ArmWatch", {
  target: StreamId,
  input: {
    watch: Watch,
    baselines: Schema.Array(AccountBaseline),
    expectedRevision: Schema.NullOr(Schema.Natural),
  },
  events: [WatchArmed],
  rejects: [WatchBusy, WatchChanged],
});

export const DisarmWatch = Domain.Command("DisarmWatch", {
  target: StreamId,
  input: { id: WatchId },
  events: [WatchDisarmed],
  rejects: [WatchBusy],
});

export const ObserveFreshness = Domain.Command("ObserveFreshness", {
  target: StreamId,
  input: {
    ...WatchVersion,
    now: Timestamp,
    syncedAt: Schema.NullOr(Timestamp),
  },
  events: [FreshnessObserved],
  rejects: [WatchChanged],
});

export const StagePage = Domain.Command("StagePage", {
  target: StreamId,
  input: {
    ...WatchVersion,
    next: Token,
    messages: Schema.Array(InboundMetadata),
    bodyMatches: Schema.Array(Identifier),
  },
  events: [PageStaged],
  rejects: [WatchChanged],
});

export const RecordBackstop = Domain.Command("RecordBackstop", {
  target: StreamId,
  input: { ...WatchVersion, findings: Schema.Array(BackstopFinding) },
  events: [BackstopChecked],
  rejects: [WatchChanged],
});

export const ConfirmFire = Domain.Command("ConfirmFire", {
  target: StreamId,
  input: {
    id: WatchId,
    fireId: Schema.NonEmptyString,
    receipt: DeliveryReceipt,
  },
  events: [FireConfirmed],
});

export const AdvanceCursor = Domain.Command("AdvanceCursor", {
  target: StreamId,
  input: { id: WatchId, account: Identifier },
  events: [CursorAdvanced],
});

export const Watches = Domain.Aggregate("Watches", {
  id: StreamId,
  state: RosterState,
  initial: { watches: [] },
  commands: [
    ArmWatch,
    DisarmWatch,
    ObserveFreshness,
    StagePage,
    RecordBackstop,
    ConfirmFire,
    AdvanceCursor,
  ],
  decide: {
    ArmWatch: (state, command) => {
      const existing = findWatch(state, command.watch.id);

      if ((existing?.revision ?? null) !== command.expectedRevision) {
        return new WatchChanged();
      }

      if (existing && isBusy(existing)) {
        return new WatchBusy();
      }

      return [
        new WatchArmed({ watch: command.watch, baselines: command.baselines }),
      ];
    },
    DisarmWatch: (state, { id }) => {
      const entry = findWatch(state, id);

      if (entry && isBusy(entry)) {
        return new WatchBusy();
      }

      return entry?.active === true ? [new WatchDisarmed({ id })] : [];
    },
    ObserveFreshness: (state, { id, account, revision, now, syncedAt }) => {
      const entry = findWatch(state, id);
      const source = entry && findAccount(entry, account);

      if (entry?.active !== true || !source || entry.revision !== revision) {
        return new WatchChanged();
      }

      const stale = sourceIsStale(now, syncedAt, staleThreshold(entry.watch));

      if (stale) {
        const fire = fireFor(
          entry.watch,
          account,
          new SourceStale({ syncedAt, account }),
          revision
        );

        return [new FreshnessObserved({ id, account, stale, fire })];
      }

      if (source.stale) {
        const fire = fireFor(
          entry.watch,
          account,
          RecoveredNotice.make({}),
          revision
        );

        return [new FreshnessObserved({ id, account, stale, fire })];
      }

      return [];
    },
    StagePage: (
      state,
      { id, account, revision, next, messages, bodyMatches }
    ) => {
      const entry = findWatch(state, id);
      const source = entry && findAccount(entry, account);

      if (entry?.active !== true || !source || entry.revision !== revision) {
        return new WatchChanged();
      }

      if (source.stagedCursor !== null || source.stale) {
        return [];
      }

      const seen = new Set(entry.seen);
      const inbound = selectInbound(entry.watch, messages, seen, bodyMatches);

      for (const { messageId } of inbound) {
        seen.add(messageId);
      }

      const senderlessIds = unseenSenderlessIds(messages, seen);

      if (
        inbound.length === 0 &&
        senderlessIds.length === 0 &&
        next === source.cursor
      ) {
        return [];
      }

      return [
        new PageStaged({
          id,
          account,
          next,
          senderlessIds,
          candidates: inbound.map((message) => candidateFor(account, message)),
          fires: inbound.map(({ messageId, threadId }) =>
            fireFor(
              entry.watch,
              account,
              InboundNotice.make({ messageId, threadId }),
              revision
            )
          ),
        }),
      ];
    },
    RecordBackstop: (state, { id, account, revision, findings }) => {
      const entry = findWatch(state, id);

      if (entry?.active !== true || entry.revision !== revision) {
        return new WatchChanged();
      }

      if (entry.watch.replyWithinMs === undefined) {
        return [];
      }

      const checked = new Map(
        findings.map(({ messageId, answered }) => [messageId, answered])
      );

      const closed = entry.candidates.filter(
        (candidate) =>
          candidate.account === account && checked.has(candidate.messageId)
      );

      if (closed.length === 0) {
        return [];
      }

      return [
        new BackstopChecked({
          id,
          closed: closed.map(({ messageId }) => messageId),
          fires: closed.flatMap(({ messageId, threadId }) =>
            checked.get(messageId) === false
              ? [
                  fireFor(
                    entry.watch,
                    account,
                    UnansweredNotice.make({ messageId, threadId }),
                    revision
                  ),
                ]
              : []
          ),
        }),
      ];
    },
    ConfirmFire: (state, { id, fireId, receipt }) =>
      findWatch(state, id)?.pending.some(
        ({ request }) => request.fireId === fireId
      ) === true
        ? [new FireConfirmed({ id, fireId, receipt })]
        : [],
    AdvanceCursor: (state, { id, account }) => {
      const entry = findWatch(state, id);
      const source = entry && findAccount(entry, account);

      return entry &&
        source &&
        source.stagedCursor !== null &&
        !entry.pending.some((fire) => fire.account === account)
        ? [new CursorAdvanced({ id, account, next: source.stagedCursor })]
        : [];
    },
  },
  evolve: {
    WatchArmed: (state, { watch, baselines }) => {
      const archived = findWatch(state, watch.id);

      const accounts = baselines.map(({ account, cursor }) => ({
        account,
        cursor,
        stagedCursor: null,
        stale: false,
      }));

      const selected = baselines.flatMap(({ candidates }) => candidates);
      const newCandidates = selected.filter(isBackstopCandidate);

      const refreshed = new Map(
        selected.map((candidate) => [candidate.messageId, candidate])
      );

      const excluded = new Set(
        watch.excludeSenders?.map((sender) => sender.toLowerCase())
      );

      const started = {
        watch,
        active: true,
        accounts,
        revision: 0,
        pending: [],
        seen: [
          ...new Set([
            ...selected.map(({ messageId }) => messageId),
            ...baselines.flatMap(({ senderlessIds }) => senderlessIds ?? []),
          ]),
        ],
        candidates: watch.replyWithinMs === undefined ? [] : newCandidates,
      };

      return archived === undefined
        ? { watches: [...state.watches, started] }
        : replace(state, watch.id, (entry) => ({
            ...entry,
            watch,
            active: true,
            accounts: accounts.map((source) => ({
              ...source,
              stale: findAccount(entry, source.account)?.stale ?? false,
            })),
            seen: [...new Set([...entry.seen, ...started.seen])],
            candidates:
              watch.replyWithinMs === undefined
                ? []
                : [
                    ...entry.candidates.flatMap((candidate) => {
                      const evidence = refreshed.get(candidate.messageId);

                      const known =
                        evidence?.account === candidate.account
                          ? evidence
                          : candidate;

                      const senderAllowed =
                        excluded.size === 0 ||
                        (known.from !== undefined &&
                          !matchesSelector(known.from.toLowerCase(), excluded));

                      return isBackstopCandidate(known) && senderAllowed
                        ? [known]
                        : [];
                    }),
                    ...newCandidates.filter(
                      ({ messageId }) => !entry.seen.includes(messageId)
                    ),
                  ],
          }));
    },
    WatchDisarmed: (state, { id }) =>
      replace(state, id, (entry) => ({ ...entry, active: false })),
    FreshnessObserved: (state, { id, account, stale, fire }) =>
      replace(state, id, (entry) => ({
        ...replaceAccount(entry, account, (source) => ({ ...source, stale })),
        pending: [...entry.pending, fire],
      })),
    PageStaged: (
      state,
      { id, account, next, fires, candidates, senderlessIds }
    ) =>
      replace(state, id, (entry) => ({
        ...replaceAccount(entry, account, (source) => ({
          ...source,
          stagedCursor: next,
        })),
        seen: [
          ...entry.seen,
          ...candidates.map(({ messageId }) => messageId),
          ...(senderlessIds ?? []),
        ],
        pending: [...entry.pending, ...fires],
        candidates:
          entry.watch.replyWithinMs === undefined
            ? entry.candidates
            : [...entry.candidates, ...candidates.filter(isBackstopCandidate)],
      })),
    BackstopChecked: (state, { id, closed, fires }) =>
      replace(state, id, (entry) => ({
        ...entry,
        candidates: entry.candidates.filter(
          ({ messageId }) => !closed.includes(messageId)
        ),
        pending: [...entry.pending, ...fires],
      })),
    FireConfirmed: (state, { id, fireId }) =>
      replace(state, id, (entry) => ({
        ...entry,
        pending: entry.pending.filter(
          ({ request }) => request.fireId !== fireId
        ),
      })),
    CursorAdvanced: (state, { id, account, next }) =>
      replace(state, id, (entry) =>
        replaceAccount(entry, account, (source) => ({
          ...source,
          cursor: next,
          stagedCursor: null,
        }))
      ),
  },
});

export const Mailwatch = Domain.Model("Mailwatch", {
  aggregates: [Watches],
});

export const mailwatchModel = Mailwatch.layer(Layer.empty);

export const MailwatchApi = Domain.Api("MailwatchApi", {
  model: Mailwatch,
  commands: ["DisarmWatch"],
  views: [],
  streams: [],
  queries: [],
});
