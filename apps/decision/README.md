# Decision server

`@rat-stack/decision-server` hosts [`@rat-stack/decision-domain`](../../packages/decision-domain/README.md) as a private Cloudflare Worker. The `DecisionStack` in [`alchemy.run.ts`](alchemy.run.ts) serves it at `decision.ratcode.app`. It is a separate stack with its own state store. The public site and `apps/infra` never import it.

## Routes

| Route                      | Who may call it                              |
| -------------------------- | -------------------------------------------- |
| `GET /healthz`             | Anyone. It says only that the service is up. |
| `/person`                  | A person                                     |
| `/switchboard`             | Switchboard                                  |
| `/desk`                    | A desk                                       |
| `/side-chat`               | The side chat that owns the card             |
| `POST /ws-ticket`          | A person or Switchboard                      |
| `GET /ws?ticket=…&since=…` | Whoever holds an unused ticket               |
| `GET /ws?since=…`          | A person or Switchboard, with a bearer token |
| `GET /stream?since=…`      | A person or Switchboard                      |
| `GET /export`              | A person or Switchboard                      |

A request with no valid credential gets `401`, whatever the path. A valid credential on somebody else's route gets `403`.

Each caller's routes serve one Domain Api in two ways:

- **JSON:** `POST /person/SubmitDecision` with `{ "target": "card-1", "input": { … } }`. Send reads such as `ListInbox` by `POST` or `QUERY` with `{ "input": { … } }`. A refusal keeps its own status.
- **Typed client:** `PersonApi.clientHttp("https://decision.ratcode.app/person")`. Set the `authorization` header on the `HttpClient`. The fence reads HTTP headers, so a token passed in the call's own `headers` option is refused.

A JSON command or query with an unreadable or invalid body returns `400 bad-request`. Nothing was recorded. Correct the body before retrying. A wrong content type returns a plain-text `415` and records nothing. A `503 unavailable` can come after a write. Retry with the same key.

## Chat ties, edits and withdrawals

Read `GET /person/capabilities` before offering a chat action. All chat switches default to off. The Worker compares the parsed, trimmed setting to `true`. Quotes and surrounding spaces can disappear during parsing. Varlock can also turn `TRUE`, `1`, `yes` or `t` into `true` before deployment. Set `true` or `false` explicitly, then check the reported capabilities.

- `DECISION_SIDE_CHAT_EDITS` (`sideChatEdits`) allows `POST /person/EditDecision` and `POST /person/TakeBackEdit`. Send the same version fields, fresh chat provenance and exact words, replacing `patch` with the latest outstanding `editMessageId`. Count take-backs in `personEditsSeen`. Leave it off until the sync respects person edits.
- `DECISION_SIDE_CHAT_CLOSE` (`sideChatClose`) allows `POST /person/NoteDecision` with `close: true`. Leave it off until the watcher handles withdrawals, including recovery from `/export`.

`DECISION_SIDE_CHAT_TIE` defaults to off. Set it to `true` and redeploy to enable ties. When `GET /person/capabilities` reports `sideChatTie: true`, the person can send `tieSideChat: { environmentId, threadId }` beside `provenance` on SubmitDecision, EditDecision or NoteDecision with `close: true`. Each action still needs its own switch. To stop new ties, set the tie switch to `false` and redeploy. Saved retries still work. For new actions in an existing chat, omit `tieSideChat`. On `SideChatTaken`, use the chat in the returned record.

The index folds `SideChatTied` but the live feed assigns it no cursor. The action carries the updated record. **After the first tie, never roll back to an older build.** It cannot replay that event. Fix forward with a build that reads it.

Keep these switches off on older builds. Chat answers require `DECISION_SIDE_CHAT_ANSWERS` (`sideChatAnswers`).

Only the person API accepts these changes. To close, send the `cardRevision` and `contentChangedAt` the person saw. Omit the time only if the card had none. On `SubmissionConflict`, show the current card for review. Ordinary notes need no time. The chat server must verify who wrote the message, that it follows `contentChangedAt`, and that the person explicitly asked for the change. Never treat a bare yes as a withdrawal.

The watcher must deliver the note's `withdrawalNotice` and `withdrawn: true` with the quote, even after a reconnect. A closed card authorizes nothing. A desk can ask again on a new card.

## Person notes

`GET /person/capabilities` reports `personNotes: false` unless the deploy sets `DECISION_PERSON_NOTES=true`. This controls button visibility only. The person can always call `POST /person/NoteDecision` with `target` and an `input` containing `body`, `cardRevision`, `idempotencyKey` and `provenance` (a PersonTap). Retry with the same key and exact text.

Read `reply.record.personNotes` and `reply.record.withDesk`. A waiting card is in the snoozed view. The index stores `DecisionNoted`; live clients see `DecisionAnnotated`. Consumers should deduplicate by `noteId`, including after a snapshot. The web desk labels the person's words “You”. Turning the setting off hides the button without removing saved notes. After the first note is saved, never roll the Worker back to a build that cannot read `DecisionNoted`. Turning off the switch does not make that rollback safe.

## Credentials

Set these where you deploy. `.env.schema` describes each one.

- **Person:** a Cloudflare Access sign-in, or `DECISION_PERSON_ACTION_TOKEN` for taps and verified person messages that T3 Server forwards. `DECISION_SIDE_CHAT_ANSWERS` defaults to false. Check `sideChatAnswers` on `GET /person/capabilities`. Turning it off refuses new chat submissions but keeps saved retries and undo available. Never give the token to the agent. Access needs `CF_ACCESS_AUD`, `CF_ACCESS_TEAM_DOMAIN` and `DECISION_PERSON_EMAILS` together. Answers sent with the token are recorded as `t3-person-action`.
- **Switchboard:** `DECISION_SWITCHBOARD_TOKEN`.
- **Desks:** `DECISION_DESK_TOKENS`, a comma-separated list of `<deskName>:<token>`. List a desk twice while you rotate its token.
- **Side chat:** a signed token for one card and one thread. Mint it with `mintSideChatToken` from `@rat-stack/decision-server/side-chat-token` and `DECISION_SIDE_CHAT_SECRET`. It is an HS256 JWT with `decisionId`, `threadId`, `iat`, `exp` and the audience `decision-side-chat`. It stops working at `exp`, or after 24 hours if that is sooner.

To rotate T3 Server's logins without a gap, put the new values in `DECISION_PERSON_ACTION_TOKEN_NEXT` and `DECISION_SIDE_CHAT_SECRET_NEXT` and deploy. The Worker then accepts the old and new value for each role. Move T3 Server to the new values and check a card. Then put the new values in the main settings, empty the `_NEXT` ones and deploy again. Side chats opened with the old secret end at that point.

Every secret needs at least 32 characters, and no value may be set twice. A bad setting stops the deploy. If one reaches a running Worker, every private route answers `401`.

The stack does not create the Access application. If Access covers the whole host, T3 Server, Switchboard and the desks also need an Access service token to reach the Worker. An Access sign-in is ignored on requests from another origin, and it never opens `/ws` by itself. Browsers use a ticket.

## Live inbox

`InboxHub` is one Durable Object. It keeps the current inbox, the last 500 frames and the unused tickets. A frame goes out after its event reaches D1. The hub drops an event it has already sent.

- Frames are `InboxStreamFrame` from `@rat-stack/decision-domain/inbox-stream`.
- You get a `SnapshotResync` when `since` is missing, `0`, too old or ahead of the hub. Otherwise you get each frame after `since`, or nothing if you are up to date.
- Cursors rise by one. If you see a gap, reconnect with the last cursor you handled.
- `/stream` is Server-Sent Events. Each event's `id` is its cursor, so a browser resumes through `Last-Event-ID`.
- A ticket is random, works once and lasts 15 seconds. The hub stores only its hash.
- A snapshot leaves out cards answered more than seven days ago. `ListInbox` with `view: "answered"` still lists them.
- Send `ping` on a socket to get `pong`.

## Deadlines and wakes

Each card's own alarm releases its answer and ends its snooze. A cron runs every minute and settles any card whose alarm did not fire. The domain refuses an early or repeated release, so running both is safe.

When an answer is released, the Worker sends one signed `POST` to `DECISION_WAKE_WEBHOOK_URL`. A reply outside `2xx` fails the delivery and the model sends it again, so drop a `decision-wake-id` you have already handled. To check a wake:

1. Compute HMAC-SHA256 with `DECISION_WAKE_HMAC_SECRET` over `<decision-timestamp>.<raw body>`.
2. Compare `v1=<lowercase hex>` with `decision-signature`.
3. Refuse a `decision-timestamp` that is too old for you. It is in milliseconds.

With no URL and no secret set, a release only logs a warning.

## Back up

`GET /export` returns an `InboxColdExport` with every card, proposals included. Text is copied exactly, so `{{name}}` wrappers survive. It holds no credential.

## Remove the cartridge

1. Save `GET /export`.
2. Destroy `DecisionStack`. Production keeps `DecisionWorker` and `DecisionIndexDatabase` until their owner deletes them.
3. Delete `apps/decision` and its entries in `scripts/cartridge-seams.ts`, `scripts/turbo-inputs-source.ts`, `tools/oxlint/landmines/baseline.json` and `.env.schema`, then run `pnpm install`.

No other workspace depends on it.

## Check

Run `pnpm --filter @rat-stack/decision-server check build test`. The unit tests run the routes over an in-memory Domain and SQLite. The runtime tests boot the bundled Worker in local `workerd` with real sockets, D1, alarms and a webhook receiver.
