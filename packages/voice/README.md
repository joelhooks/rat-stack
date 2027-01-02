# Voice

A host can start synthesizing a reply while a caller is still talking. Only the matching final turn can release the audio, lips and expression cues. If speech resumes, the host cuts that reply and prepares a fresh one.

## One owner per call

Run `openCall` in an Effect scope with a call-specific `VoiceTransport`, `AvatarSink` and `RecallProvider`. The [machine](src/machine.ts) runs through `createEffectActor`. Its snapshot contains the phase and a monotonically increasing reply number. The scope owns the queued media, memory lookup and actor. Nothing persists across calls.

| Phase | Host action | Result |
| --- | --- | --- |
| waiting | `startGreeting()` or `skipGreeting()` | Start reply 1 or listen immediately if the host has no opener. |
| greeting | `push(1, batch)` and `finish(1)` | Ignore interruption until the transport drains. Hang-up still clears audio and avatar output. |
| listening | `prewarm(turn)` on partials and `prepare(turn)` on an eager boundary | Return a reply ID. |
| prepared | `push(id, batch)` and `commit(id, finalTurn)` | Start the playout actor only on an exact match. A mismatch discards the queue. |
| speaking | Continue pushing and call `finish(id)` once synthesis ends | Return to listening after the transport drains. The producer can also finish before commit. |
| prepared or speaking | `interrupt(id)` | Revoke the reply and discard its remaining batches. A late interrupt cannot cancel a newer reply. |
| any | `close()` or leave the scope | Release pending work. A new connection requires new admission. |

The greeting plays through while the worker collects caller finals in memory. Once the greeting drains or synthesis fails, the worker joins those sentences in arrival order with a single space and answers them as one turn. If speech has started or resumed and the final is still pending, the worker waits for it and includes it in that turn. Interim and eager text never enters the buffer. Empty and punctuation-only finals end speech without adding a sentence. Hang-up discards the buffer.

The host creates each turn revision. Reuse it only while the prompt inputs and tool authority stay the same. `sameTurn` requires the same revision and full text after Unicode NFC, case and whitespace normalization. “send US” and “send us” count as the same turn, so the host must bump the revision if the meaning changes. Punctuation matters for playout. “Cancel it?” cannot authorize “Cancel it!” and a partial prefix cannot authorize a longer reply.

## Trust and memory

An empty allowlist admits no private callers. Guests and inbound SIP caller IDs get public audio only. Outbound SIP and WebRTC also require the transport to verify the principal and reserve the connection. The port must report disconnection on roster or ownership loss. Once the call observes a disconnect, it refuses further memory access and playout even if the port reconnects. Open a new call for fresh admission.

FaceTime admission requires the host to configure `bridge.roomPrefix` and `bridge.identityPrefix`. The room and identity must each have a nonempty suffix after the configured prefix. The cartridge checks room equality, field syntax and a two-minute clock window. The transport must verify the HMAC-SHA256 signature on `claimBody`, bind the sole bridge participant to this connection, and atomically reject replay. The body uses UTF-8 and LF between room, bridge identity, caller and integer Unix seconds.

`prewarm` debounces a read-only lookup for verified calls. Only the memory key ignores trailing periods, question marks and exclamation marks. Adapters must translate outages into a failed `RecallProvider.lookup` with `MemoryUnavailable`. Never return outage messages as notes. The cache treats successful notes as data, expires them after the configured lifetime and drops failures.

`recall(turn)` returns an already completed match or an empty Option immediately. Keep an existing generation running on a miss. Commit, cancellation and close discard the candidate. Replaced fibers receive interruption and the scope joins outstanding finalizers. The host must keep mutating tools out of speculative generation and route authorized tools through their own Rat Stack capabilities.

## In-call history

Each `run` keeps one ordered list in memory. It starts with the audible greeting as an assistant entry. A committed final adds the caller's exact text as a user entry, even if the reply fails or gets cut before the first sound. An eager request sees the same prior history as a fresh request. A matching final commits once. A discarded draft contributes neither its input nor its output.

Before the next request, the worker checks the previous reply ID and its local playout outcome. Silent replies contribute nothing. A fully drained reply with positive `playedMs` contributes its captions. For a cut or failed reply, the worker reads timed words in order from the start of the reply. A word counts only when it and every earlier word have ended by `playedMs / 1000`. Words may overlap or have zero duration. The prefix stops at the first missing or nonfinite time, negative start, end before its start, or end beyond playout. As with lip cues, a start more than 300 ms behind the latest start also stops the clock. Without a confirmed word the worker omits the assistant entry. The same rules apply to the greeting. Local playout estimates what the caller heard. It cannot confirm remote delivery.

Assistant entries use the caption router described below. It removes bracketed directions such as `[laughs]` and `[sighs]`, including directions split across chunks. For a cut or failed reply, it joins confirmed word texts with spaces and drops a pending bracket fragment at the cut. The worker trims the result, collapses whitespace and skips empty entries.

### Prompt contract

Use `makePrompt(persona, rules)` directly or forward all five arguments from a custom builder. The worker passes the turn, clock, recalled notes, recall reason and a redacted snapshot of prior entries. The builder keeps the cacheable `prefix` and the current `tail` with its clock, recall and turn. It also supplies two fields to `LlmProvider.generate`.

- `Redacted.value(prompt.messages)` yields a frozen array of `{ role, content }` messages. The system prefix comes first, followed by prior user and assistant entries and the current user turn once. Send this list directly to a chat API or separate its system message for a provider that requires it. Clock and recall remain separate host inputs. Adjacent user messages preserve unanswered turns.
- `prompt.historyLength` counts prior entries, including an audible greeting. It excludes the system message and current input. History has no length limit.

Only unwrap messages inside the model request. The worker wipes the redacted handles when that stream closes and discards history when the call ends. It never writes history to storage, logs, errors or inspection snapshots. Hosts must also keep unwrapped data and the current tail out of logs, traces and retained state. Log only the numeric count.

## Media boundary

The default export keeps the call independent of media SDKs. The Node entry point `@rat-stack/voice/livekit` binds LiveKit Agents 1.12.1 and its speech plugins. Keep continuous PCM outside the edge request path.

1. Connect one worker and one remote participant in a private room. Limit membership on the server. Pass the connected room, remote participant, subscribed audio track and host verifier to `openLiveKitCall(binding, request, config, speech)`. Set `request.connection` to the peer identity. The verifier must bind the principal to this participant and reserve the connection.
2. Supply `AvatarSink` and `RecallProvider` in the call scope. Pass redacted `recognitionKey`, `synthesisKey` and `voice` values in `speech`. Leave endpoint overrides unset for provider connections. The adapter sends `mip_opt_out=true` on Flux and `enable_logging=false`, `sync_alignment=true` and `pcm_16000` on ElevenLabs. It supports Dialogue (`eleven_v4_turbo`) and Flash v2.5.
3. Call the returned `run({ greeting, prompt, revision, clock })` with the host's `LlmProvider`. Supply a prompt builder from `makePrompt` and functions for the current revision and clock. The worker uses the speech plugins directly. The gate holds prepared replies without a second queue in `AgentSession`. A changed final turn discards speculative work and starts a fresh reply.
4. Close the returned `session` or leave its scope on hang-up. Loss of the input track, output publication, exclusive roster or connection ends the call even while listening. Stopping `run` clears playout before the worker drains Flux. The worker sends `CloseStream` and waits up to ten seconds for the peer to close. The host disconnects the room.

On Node 24 the worker tracks each plugin's WebSocket upgrade through the HTTP diagnostics channel. A cut cancels the model stream and its pending speech connection. Both providers have a ten-second connection limit. A Flux connection failure ends the call with `recognition`. If the avatar rejects a listening or thinking update, the affected call closes and reports `avatar` through `session.stopped` and `run`.

Each batch holds signed 16-bit interleaved PCM with `sampleRate` and `channels`. LiveKit receives and publishes 16 kHz mono. The transport refuses a mismatched output format. `session.lastOutcome()` returns the latest terminal reply ID, `finished`, `cut` or `failed`, and `playedMs`. This estimates local playout from submitted samples minus the source queue. Only a receiver can confirm delivery.

The first playout waits up to 10 seconds for the peer to subscribe to the worker's audio track. Set `binding.subscriptionTimeoutMs` to change that limit. If the wait expires, the call closes and `session.lastOutcome()` reports `failed` with reason `subscription-timeout`. Calling `session.close()` cancels the wait immediately.

Pass `modelIdleTimeoutMs` to `run` to limit the wait for the first nonempty model chunk and each subsequent chunk. The default is 15 seconds per wait. Both timeout options take positive whole milliseconds.

A model timeout, failed model request or synthesis failure cuts the reply's audio and lip cues and returns the call to listening. The failed outcome carries the reason `model` or `synthesis`. This also applies to a greeting that fails to synthesize. A model that interrupts its own stream fails with reason `model` and error type `Interrupt`. A caller interruption still records `cut`, and closing the call cancels outstanding work.

For failed replies, `session.lastOutcome()` includes an `errorType` from the fixed [`ReplyErrorType` list](src/contracts.ts). Hosts can record this field alongside the reason. Timeouts report `TimeoutException`. Known error classes and tags such as `TypeError` and `HttpError` keep their category. Other errors fall back to `Error` or `Unknown`. The worker never copies arbitrary error names, messages, stack traces or provider data into the outcome. Finished and cut replies omit the field.

`session.recallResult(turn)` distinguishes a hit, an empty result, a pending or expired lookup, an outage, a mismatched turn, a lookup that never started and access skipped for trust or call state. The worker passes the reason to the host's prompt builder as its fourth argument. The shorter `recall` method keeps the Option interface.

- `SttProvider` streams interim, eager, resumed and final transcripts. This binding uses Flux. The Nova-3 profile requires a host adapter with local turn detection.
- `LlmProvider` receives a frozen cacheable prefix from `makePrompt` and a separate clock, recall and utterance tail. Keep caller data out of the prefix.
- `TtsProvider` streams audio with timed words in seconds. Use one tag router per generation and call `finish()` to release any unfinished bracketed text. A direction starts with a letter after `[` and spans at most 64 UTF-16 code units including both brackets. A second `[` releases the unfinished text and starts a new direction. Matching ignores case. The router drops unknown directions and keeps prices, numbers, overlong brackets and unclosed text. It strips directions from plain speech, captions and visemes, even across chunks. Dialogue and Drama receive spaced laugh, sigh and whisper directions. A laugh tag works reliably at the start of a sentence, and in the middle after a short opener only sometimes. Inworld receives laugh and sigh. Flash v2.5 receives plain text.
- `VoiceTransport.ready` may wait for capacity. It must never publish. The [reply gate](src/reply-gate.ts) checks ownership and connection after that wait and before each synchronous `play` and `affect` handoff. Size the queue for the expected authorization delay. A `full` push can be retried. A `stale` push, including any push after `finish`, must be discarded.
- `clear` must synchronously revoke queued output by reply ID in both sinks. A host that buffers further must check the same ID at the final device or network handoff. The cartridge cannot retract audio already heard. When a sink throws, the call still attempts both clears and completes the requested transition before reporting the defect. An interrupted audible reply emits one `barge_in` after clearing while connected. Verified calls emit `thinking` on preparation and `listening` when ready for another turn. Canceling a prepared reply releases no queued media.
- `AvatarSink` targets the admitted playback connection. Affect v1 uses a per-call sequence starting at one, at most 400 UTF-8 bytes and a lifetime up to 3,000 ms. The only kinds are listening, thinking, speaking, barge_in, laugh, sigh and whisper.

## Lip Kit 4

Only verified calls open a [sender](src/lip-sender.ts). A greeting starts its own line immediately. A prepared reply keeps its PCM and word times in the gate until the matching turn commits. The gate then hands over the waiting frames in order and passes on each new frame as it enters the queue. A single frame can go out while audio is still waiting for capacity.

The gate checks audio independently of word alignment. Negative or non-finite times leave the text available for bracket directions. A word that ends before it starts loses only its own timing, but a word that starts more than 0.3 seconds before an earlier word stops lip cues for the rest of the reply and counts as a failure.

A stalled or failed lip send leaves audio playback running. After three failed replies the sender closes for the rest of the call, even if the caller cut replies in between. Only a completed lip sequence resets the failure count.

At 16 kHz, the speech plugin emits 1,600 samples per full frame. A queue of 64 such frames gives the sender a 6.4-second head start. The gate includes unplayed transport audio when keeping the lead below 25 seconds. If an individual frame would exceed that limit even with an empty gate, the reply continues with audio alone.

Forward `AvatarSink.lips(replyId, packet, signal)` to the admitted participant on `lipTopic` from `./livekit`, using lossy delivery. Return the send promise and honor the abort signal while the send is pending. The [room test](test/room.live.ts) shows the targeted data publish. A cut, failure or hang-up discards outstanding cues without a wire message. Only a complete reply gets an `end` packet after audio drains. The next reply starts a fresh line with sequence number one.

The [golden cases](test/fixtures/lip-cases-1.json) cover the Lip Kit 4 wire format shared with a Python follower maintained outside this repository.

## Ringing pre-greeting

Pass an optional `pickedUp` effect to `converse` (or directly to `session.startGreeting(pickedUp)`). Without `pickedUp`, the greeting plays immediately and recognition starts right away.

When `pickedUp` is provided:

- The greeting goes to ElevenLabs immediately and holds in the reply gate until `pickedUp` succeeds. Before pick-up, the session emits no audio, no lip packets and no `speaking` or `listening` affect updates, and refuses turn preparation and speculative recall.
- The LiveKit output track is published and subscribed during ringing. Because playout waits for `pickedUp` before calling `VoiceTransport.ready`, `subscriptionTimeoutMs` does not abort a healthy ringing wait.
- Recognition does not start until `pickedUp` succeeds. In `./livekit`, `flux` attaches `AudioStream` before opening the Flux WebSocket so words spoken right at pick-up while recognition is still connecting are buffered and delivered in order, then answered after the greeting.
- Once `pickedUp` succeeds, buffered lip cues hand off to `LipSender` with timestamps relative to pick-up, followed by audio playout (lips first).
- If synthesis fails while ringing, any partial greeting media is discarded immediately while the session stays alive and silent until pick-up. After pick-up it proceeds directly to listening without retrying the greeting.
- The cartridge knows nothing of transport attributes or ringing deadlines; the host turns its pick-up signal into `pickedUp` and owns any ringing timeout.

## Timings

Provide `voiceTiming(onEvent)` in the call scope to observe monotonic millisecond milestones on one clock per call. All timing events contain numbers and booleans only — never transcripts, prompts, replies, identities or keys. Build one recorder per call: reply IDs start at 1 for each call, so sharing a recorder across calls suppresses `voice` and `greeting` events on later calls.

| Kind | Fields | Meaning |
| --- | --- | --- |
| `greeting` | `greetingStartMs`, `greetingEndMs` | First submitted greeting frame to greeting completion or cut. |
| `recognition` | `speechStartMs`, `firstTextMs?`, `eagerMs?`, `lastLoudFrameMs?`, `finalMs`, `eager` | Per-turn recognition milestones. `resumed` clears any earlier `eagerMs` and resets `eager` until a new eager boundary arrives. |
| `model` | `replyId`, `eager`, `modelRequestMs`, `modelFirstWordMs?` | Model stream request start and first nonempty chunk. |
| `voice` | `replyId`, `eager`, `ttsFirstTextMs?`, `ttsConnectedMs?`, `ttsFirstAudioMs?`, `ttsFirstFrameMs?` | Synthesis text start, ElevenLabs socket open, first synthesized PCM chunk and first submitted playout frame. |
| `loudness` | `atMs`, `peak`, `lastLoudFrameMs?` | Periodic one-second input peak summary (`0..32767`). |

`lastLoudFrameMs` updates on any input frame whose peak reaches 300 or higher, so steady background noise can carry it right up to `finalMs` and make the gap from end-of-speech look shorter than the actual pause.

Timing hooks are isolated from call execution: synchronous throws and rejected promises from `onEvent` or a custom `VoiceTimingRecorder` are caught and swallowed without failing or stalling the call.

## Private diagnostics and evidence

`voiceCapabilities(session)` binds five read-only checks under `voice.inspect`. The host must supply `Authorize` for the session. The checks cover available services, status, speech profiles, turn equivalence and affect wire validity. They omit identities, allowlists and transcript contents from outputs. No site, CLI, MCP, HTTP or infrastructure mount is installed.

Run `pnpm --filter @rat-stack/voice test`. The [bounded model](spec/Voice.spock) explores two reply IDs, delayed publication, trust and outages. [Trace replay](test/voice-spec.test.ts) checks the four counterexamples against the real actor. [Generated histories](test/machine.model.test.ts) and [delayed publishers](test/playout.test.ts) exercise the same ports under controlled time. The [synthetic recording](test/contracts.test.ts) uses 1,600 and 320 samples from a loopback session.

The default [conversation tests](test/conversation.test.ts) check changed final turns, recall reasons, cue delivery, cancellation, failure recovery and how the native source queue affects `playedMs`. The [wire tests](test/wire.test.ts) exercise the speech plugins against loopback WebSockets. They check Flux opt-out, repeated interim transcripts, the close handshake and Dialogue logging, alignment and PCM.

## Run a real local room

Use the `livekit-server` binary from the LiveKit server 1.14.1 release. From the workspace root, start a disposable development server in a separate terminal. The [Linux configuration](test/livekit.yaml) restricts signaling and UDP media to loopback and disables TCP media. Keep its public development credentials on loopback.

```sh
livekit-server --config packages/voice/test/livekit.yaml
```

From the workspace root, run `pnpm --filter @rat-stack/voice test` to build prerequisites, then `pnpm --filter @rat-stack/voice test:livekit`. Stop the server after the run. The [room test](test/room.live.ts) uses real RTC participants and the published Node plugins. The provider sockets run on loopback with synthetic responses. Distinct tones identify the greeting and reply at the receiver. For Dialogue and Flash, the test holds back the final turn while sending another 200 ms of input, then counts reply samples through 500 ms of barge-in. It also checks speech during the opener, synthesis failure, the Flux close handshake and temporary roster loss. A multi-turn call also sends requests to a loopback HTTP model server. It checks every message list across an eager mismatch, a committed eager reply cut during playback and a silent synthesis failure. It needs no provider credentials.

Only the live room test verifies that microphone audio crosses the room, the remote listener hears a protected greeting, an eager reply remains silent at the receiver until the final turn, barge-in cuts audible output, and actual hang-up or a temporary roster change revokes the connection.

## Does the final turn add a period?

A separate provider measurement sent the same six synthetic English utterances to both streaming APIs with model improvement disabled. Each utterance used a fresh socket, eSpeak NG 1.52 at 145 words per minute, 16 kHz mono linear PCM in 80 ms chunks and two seconds of trailing silence. Flux used `flux-general-en` with eager and final thresholds of 0.4 and 0.7. Nova-3 used English, interim results, punctuation and smart formatting.

| Comparison | Paired results | Final periods | Only a trailing period changed |
| --- | --: | --: | --: |
| Flux eager to final | 5 of 6 | 4 | 0 |
| Nova-3 last nonempty interim to final | 6 of 6 | 5 | 0 |

Flux returned no final for one input. Two Nova-3 finals gained a period alongside other changes. This sample gives no reason to relax authorization. [Turn matching](test/recall.test.ts) keeps both periods and question marks significant. Only speculative memory lookup can ignore them.

## Remove the cartridge

Switch the call entry to `@rat-stack/voice/off` to refuse new calls. Close active scopes, remove the host bindings and dependency, then delete the package. Remove `@livekit/agents-plugin-elevenlabs@1.12.1` from `patchedDependencies` in `pnpm-workspace.yaml` and its row from `PROVENANCE.md`, then run `pnpm install`. Remove the unmounted registration and its evidence ledger entry when deleting this workspace. There are no provisioned resources or retained records to migrate.
