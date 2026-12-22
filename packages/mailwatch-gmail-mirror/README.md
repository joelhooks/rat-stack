# Mailwatch Gmail mirror adapter

This package supplies Mailwatch's `MailboxSources` from a local Gmail API mirror: one SQLite index per account at `<root>/<account>/index.sqlite`. It only reads. Each call opens the index read-only in a single read transaction and closes it again, so the mirror stays the sole writer and every page comes from one snapshot.

```ts
import { gmailMirrorSources } from "@rat-stack/mailwatch-gmail-mirror";

const sources = gmailMirrorSources({
  root: mirrorRoot,
  accounts: watchedAccounts,
});
```

The host passes the root and account list in from its own configuration. Any account outside that list, or containing a path separator, is `SourceUnavailable`.

## What the index must provide

- `messages` with `id`, `thread_id`, `internal_date` (ms), `labels` (space-separated Gmail label ids), `from_addr` and `to_addr` (raw headers), `subject`, `deleted`, and `arrival_seq`.
- `messages.attachments` is nullable JSON. The mirror stores one object per part as `{name, type, size}`, and records an inline `text/calendar` part (an Outlook-style invite with no filename) as `{name: "invite.ics", type: "text/calendar"}`. The adapter marks `text/calendar` parts and filenames ending in `.ics` as invites, regardless of case. It does not read attachment bytes.
- Body watches read the mirror's content-bearing FTS5 table `fts` (with a `body` column), reached through `fts_map(id, fts_rowid)`; FTS rowids are independent of `messages` rowids. The mirror writes both rows with the message. The adapter reads only requested, visible message rows, checks the stored text with case-insensitive substring matching, and returns only matching IDs. It does not use the FTS query parser, so operators, punctuation and partial words stay literal.
- `arrival_seq` is strictly increasing and unique. The mirror assigns it when a message becomes visible: on first fetch, and again when it leaves SPAM, TRASH or DRAFT or is undeleted. A refetch or relabel keeps it.
- `meta` row `fresh_at`: unix seconds of the last complete sync.

An index without `arrival_seq` is `SourceUnavailable` until the mirror migrates it. An index missing the FTS schema refuses body lookups with `SourceUnavailable`; watches without body terms do not query it.

## Cursor contract

- **Live:** `after` is an `arrival_seq`. A page holds visible messages with a larger sequence, in arrival order, up to `livePageSize` (default 5000). A full page sets `nextCursor` to its last message; a short page sets it to the highest sequence in the index, hidden mail included. Selection never looks at `internal_date`, so a backfilled message with an old Gmail date still arrives, and a relabel cannot make one arrive twice. The cursor is exact, so `overlapMs` can be omitted and is ignored if given.
- **Replay:** the first page fixes a snapshot at the current highest sequence. Pages walk that snapshot in arrival order, keep messages with `internal_date >= since`, and carry `{after, end}` as the continuation. Every page returns the snapshot end as `nextCursor`, so mail that lands during a replay is left for the next Live tick.
- **Visible** means `deleted = 0` and none of SPAM, TRASH or DRAFT.
- `syncedAt` is `fresh_at` in milliseconds, or `null` before the first sync.

## Message shape

- `from` is the bare, lowercased address, or `""` when the header has none. Mailwatch never fires on an empty sender but still moves the cursor past it.
- `replyKey` is not set yet: the mirror does not store Message-ID or References.
- `to` is the parsed recipient list: bare, lowercased, empties and group syntax dropped.
- `direction` is `outbound` when the message carries SENT, including mail to yourself that also carries INBOX.
- `repliesIn(threadId, since)` returns messages in the thread after `since` that carry SENT and not DRAFT. A sent reply still counts if it was later trashed or deleted.

## Remove the cartridge

Nothing in rat-stack imports this package. A host that drops it keeps its tick command through `@rat-stack/mailwatch/off`, and the cartridge-removal matrix checks that.
