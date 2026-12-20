import { Clock, Effect, Schema } from "effect";

import {
  ArmWatch,
  Watches,
  findAccount,
  fireFor,
  InboundNotice,
  UnansweredNotice,
  overlapWindow,
  replyWindow,
  roster,
  selectInbound,
  staleThreshold,
  Watch,
} from "./mailwatch-model.ts";
import type { AccountBaseline, Fire } from "./mailwatch-model.ts";
import { MailboxSources, ReplayCursor, Timestamp } from "./ports.ts";
import type { MailboxPage } from "./ports.ts";
import {
  day,
  dueForBackstop,
  inReplayWindow,
  replyOnTime,
  sourceIsStale,
} from "./rules.ts";

export const ReplayWindow = Schema.Struct({
  since: Timestamp,
  until: Timestamp,
});

export const decodeWatch = Schema.decodeUnknownEffect(Watch);

const maxPages = 256;

export class ReplayUnavailable extends Schema.TaggedError<
  ReplayUnavailable,
  { readonly brand: unique symbol }
>()("ReplayUnavailable", {
  reason: Schema.Literals([
    "invalid-window",
    "invalid-cursor",
    "source-stale",
    "page-budget",
  ]),
}) {
  override get message() {
    return `Mailbox replay did not complete (${this.reason}). Check the mirror or choose a narrower replay window before arming.`;
  }
}

const replayAccount = Effect.fn("Mailwatch.replayAccount")(
  function* replayAccount(
    watch: typeof Watch.Type,
    account: string,
    seen: Set<string>,
    since: number,
    now: number,
    requestedUntil: number | undefined
  ) {
    const registry = yield* MailboxSources;
    const source = yield* registry.forAccount(account);
    const fires: (typeof Fire.Type)[] = [];
    const candidates: (typeof AccountBaseline.Type.candidates)[number][] = [];
    const positions = new Set<string>();
    let continuation: string | null = null;
    let horizon = requestedUntil;

    for (let page = 0; page < maxPages; page += 1) {
      const evidence: typeof MailboxPage.Type = yield* source.listSince({
        ...ReplayCursor.make({ since, continuation }),
      });

      const { messages, nextCursor, syncedAt } = evidence;

      if (
        sourceIsStale(now, syncedAt, staleThreshold(watch)) ||
        syncedAt === null
      ) {
        return yield* new ReplayUnavailable({ reason: "source-stale" });
      }

      const until = horizon ?? Math.min(now, syncedAt);
      horizon = until;

      if (syncedAt < until) {
        return yield* new ReplayUnavailable({ reason: "source-stale" });
      }

      for (const { date, messageId, threadId } of selectInbound(
        watch,
        messages.filter((message) =>
          inReplayWindow(message.date, since, until)
        ),
        seen
      )) {
        seen.add(messageId);
        candidates.push({ account, messageId, threadId, date });
        fires.push(
          fireFor(
            watch,
            account,
            InboundNotice.make({ messageId, threadId }),
            0
          )
        );
      }

      if (evidence.continuation === null) {
        for (const { date, messageId, threadId } of candidates) {
          if (dueForBackstop(date, syncedAt, until, replyWindow(watch))) {
            const replies = yield* source.repliesIn(threadId, date);

            if (
              !replies.some((reply) =>
                replyOnTime(reply, { date, threadId }, replyWindow(watch))
              )
            ) {
              fires.push(
                fireFor(
                  watch,
                  account,
                  UnansweredNotice.make({ messageId, threadId }),
                  0
                )
              );
            }
          }
        }

        return {
          window: { since, until },
          fires,
          baseline: { account, cursor: nextCursor, candidates },
        };
      }

      if (positions.has(evidence.continuation)) {
        return yield* new ReplayUnavailable({ reason: "invalid-cursor" });
      }

      ({ continuation } = evidence);
      positions.add(evidence.continuation);
    }

    return yield* new ReplayUnavailable({ reason: "page-budget" });
  }
);

const preview = Effect.fn("Mailwatch.preview")(function* preview(
  watch: typeof Watch.Type,
  requested: typeof ReplayWindow.Type | undefined,
  armWindow: boolean
) {
  const now = yield* Clock.currentTimeMillis;

  const since =
    requested?.since ??
    Math.max(0, now - Math.max(14 * day, armWindow ? overlapWindow(watch) : 0));

  if (
    requested !== undefined &&
    (since > requested.until || requested.until > now)
  ) {
    return yield* new ReplayUnavailable({ reason: "invalid-window" });
  }

  const seen = new Set<string>();

  return yield* Effect.forEach([...new Set(watch.sources)], (account) =>
    replayAccount(watch, account, seen, since, now, requested?.until)
  );
});

export const replay = Effect.fn("Mailwatch.replay")(function* replay(
  input: Partial<typeof Watch.Type>,
  requested?: typeof ReplayWindow.Type
) {
  const watch = yield* decodeWatch(input);
  const accounts = yield* preview(watch, requested, false);

  return accounts.map(({ window, fires, baseline }) => ({
    account: baseline.account,
    window,
    fires,
  }));
});

export const arm = Effect.fn("Mailwatch.arm")(function* arm(
  input: Partial<typeof Watch.Type>
) {
  const watch = yield* decodeWatch(input);
  const watches = yield* Watches;
  const before = yield* watches.get(roster);
  const existing = before.watches.find((entry) => entry.watch.id === watch.id);
  const accounts = yield* preview(watch, undefined, true);

  const baselines = accounts
    .map(({ baseline }) => baseline)
    .filter(
      ({ account }) =>
        existing === undefined || findAccount(existing, account) === undefined
    );

  yield* watches.send(
    roster,
    new ArmWatch({
      watch,
      baselines,
      expectedRevision: existing?.revision ?? null,
    })
  );

  return accounts.map(({ window, fires, baseline }) => ({
    account: baseline.account,
    window,
    fires,
  }));
});
