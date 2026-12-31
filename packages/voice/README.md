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

The host creates each turn revision. Reuse it only while the prompt inputs and tool authority stay the same. `sameTurn` requires the same revision and full text after Unicode NFC, case and whitespace normalization. “send US” and “send us” count as the same turn, so the host must bump the revision if the meaning changes. Punctuation matters for playout. “Cancel it?” cannot authorize “Cancel it!” and a partial prefix cannot authorize a longer reply.

## Trust and memory

An empty allowlist admits no private callers. Guests and inbound SIP caller IDs get public audio only. Outbound SIP and WebRTC also require the transport to verify the principal and reserve the connection. The port must report disconnection on roster or ownership loss. Once the call observes a disconnect, it refuses further memory access and playout even if the port reconnects. Open a new call for fresh admission.

FaceTime admission requires the host to configure `bridge.roomPrefix` and `bridge.identityPrefix`. The room and identity must each have a nonempty suffix after the configured prefix. The cartridge checks room equality, field syntax and a two-minute clock window. The transport must verify the HMAC-SHA256 signature on `claimBody`, bind the sole bridge participant to this connection, and atomically reject replay. The body uses UTF-8 and LF between room, bridge identity, caller and integer Unix seconds.

`prewarm` debounces a read-only lookup for verified calls. Only the memory key ignores trailing periods, question marks and exclamation marks. Adapters must translate outages into a failed `RecallProvider.lookup` with `MemoryUnavailable`. Never return outage messages as notes. The cache treats successful notes as data, expires them after the configured lifetime and drops failures.

`recall(turn)` returns an already completed match or an empty Option immediately. Keep an existing generation running on a miss. Commit, cancellation and close discard the candidate. Replaced fibers receive interruption and the scope joins outstanding finalizers. The host must keep mutating tools out of speculative generation and route authorized tools through their own Rat Stack capabilities.

## Media boundary

The default export keeps the call independent of media SDKs. The Node entry point `@rat-stack/voice/livekit` binds LiveKit Agents 1.12.1 and its speech plugins. Keep continuous PCM outside the edge request path.

1. Connect one worker and one remote participant in a private room. Limit membership on the server. Pass the connected room, remote participant, subscribed audio track and host verifier to `openLiveKitCall(binding, request, config, speech)`. Set `request.connection` to the peer identity. The verifier must bind the principal to this participant and reserve the connection.
2. Supply `AvatarSink` and `RecallProvider` in the call scope. Pass redacted `recognitionKey`, `synthesisKey` and `voice` values in `speech`. Leave endpoint overrides unset for provider connections. The adapter sends `mip_opt_out=true` on Flux and `enable_logging=false`, `sync_alignment=true` and `pcm_16000` on ElevenLabs. It supports Dialogue (`eleven_v4_turbo`) and Flash v2.5.
3. Call the returned `run({ greeting, prompt, revision, clock })` with the host's `LlmProvider`. Supply a prompt builder from `makePrompt` and functions for the current revision and clock. The worker uses the speech plugins directly. The gate holds prepared replies without a second queue in `AgentSession`. A changed final turn discards speculative work and starts a fresh reply.
4. Close the returned `session` or leave its scope on hang-up. Loss of the input track, output publication, exclusive roster or connection ends the call even while listening. The worker flushes Flux and waits for the peer to close after `CloseStream`, bounded by the SDK connection timeout. The host disconnects the room.

Each batch holds signed 16-bit interleaved PCM with `sampleRate` and `channels`. LiveKit receives and publishes 16 kHz mono. The transport refuses a mismatched output format. `session.lastOutcome()` returns the latest terminal reply ID, `finished`, `cut` or `failed`, and `playedMs`. This estimates local playout from submitted samples minus the source queue. Only a receiver can confirm delivery.

`session.recallResult(turn)` distinguishes a hit, an empty result, a pending or expired lookup, an outage, a mismatched turn, a lookup that never started and access skipped for trust or call state. The worker passes the reason to the host's prompt builder as its fourth argument. The shorter `recall` method keeps the Option interface.

- `SttProvider` streams interim, eager, resumed and final transcripts. This binding uses Flux. The Nova-3 profile requires a host adapter with local turn detection.
- `LlmProvider` receives a frozen cacheable prefix from `makePrompt` and a separate clock, recall and utterance tail. Keep caller data out of the prefix.
- `TtsProvider` streams audio with timed words in seconds. Use one tag router per generation. It strips directions from plain speech, captions and visemes, even across chunks. Dialogue and Drama receive spaced laugh, sigh and whisper directions. Inworld receives laugh and sigh. Flash v2.5 receives plain text.
- `VoiceTransport.ready` may wait for capacity. It must never publish. The [reply gate](src/reply-gate.ts) checks ownership and connection after that wait and before each synchronous `play`, `lips` and `affect` handoff. Keep those calls nonblocking. Size the queue for the expected authorization delay. A `full` push can be retried. A `stale` push, including any push after `finish`, must be discarded.
- `clear` must synchronously revoke queued output by reply ID in both sinks. A host that buffers further must check the same ID at the final device or network handoff. The cartridge cannot retract audio already heard. When a sink throws, the call still attempts both clears and completes the requested transition before reporting the defect. An interrupted audible reply emits one `barge_in` after clearing while connected. Verified calls emit `thinking` on preparation and `listening` when ready for another turn. Canceling a prepared reply releases no queued media.
- `AvatarSink` targets the admitted playback connection. Affect v1 uses a per-call sequence starting at one, at most 400 UTF-8 bytes and a lifetime up to 3,000 ms. The only kinds are listening, thinking, speaking, barge_in, laugh, sigh and whisper. Lip bytes are opaque in this slice. The later codec owns alignment, terminal packets and silence trimming. Keep rendering and inference off the callback path and measure the 26 ms p95 frame budget on the device.

## Private diagnostics and evidence

`voiceCapabilities(session)` binds five read-only checks under `voice.inspect`. The host must supply `Authorize` for the session. The checks cover available services, status, speech profiles, turn equivalence and affect wire validity. They omit identities, allowlists and transcript contents from outputs. No site, CLI, MCP, HTTP or infrastructure mount is installed.

Run `pnpm --filter @rat-stack/voice test`. The [bounded model](spec/Voice.spock) explores two reply IDs, delayed publication, trust and outages. [Trace replay](test/voice-spec.test.ts) checks the four counterexamples against the real actor. [Generated histories](test/machine.model.test.ts) and [delayed publishers](test/playout.test.ts) exercise the same ports under controlled time. The [synthetic recording](test/contracts.test.ts) uses 1,600 and 320 samples from a loopback session. The [Dialogue test](test/wire.test.ts) checks the plugin against a loopback WebSocket with synthetic PCM and alignment data.

## Run a real local room

Use the `livekit-server` binary from the LiveKit server 1.14.1 release. Start a disposable development server in a separate terminal.

```sh
livekit-server --dev --bind 127.0.0.1 --node-ip 127.0.0.1 --rtc.enable_loopback_candidate --port 17880 --rtc.tcp_port 17881 --udp-port 17882
```

From the workspace root, run `pnpm --filter @rat-stack/voice test` to build prerequisites, then `pnpm --filter @rat-stack/voice test:livekit`. Stop the server after the run. The [room test](test/room.live.ts) uses real RTC participants and the published Node plugins. The provider sockets run on loopback with synthetic responses. Distinct tones identify the greeting and reply at the receiver. For Dialogue and Flash, the test holds back the final turn while sending another 200 ms of input, then counts reply samples through 500 ms of barge-in. It also checks speech during the opener, synthesis failure, the Flux close handshake and temporary roster loss. It needs no provider credentials.

## Does the final turn add a period?

A separate provider measurement sent the same six synthetic English utterances to both streaming APIs with model improvement disabled. Each utterance used a fresh socket, eSpeak NG 1.52 at 145 words per minute, 16 kHz mono linear PCM in 80 ms chunks and two seconds of trailing silence. Flux used `flux-general-en` with eager and final thresholds of 0.4 and 0.7. Nova-3 used English, interim results, punctuation and smart formatting.

| Comparison | Paired results | Final periods | Only a trailing period changed |
| --- | --: | --: | --: |
| Flux eager to final | 5 of 6 | 4 | 0 |
| Nova-3 last nonempty interim to final | 6 of 6 | 5 | 0 |

Flux returned no final for one input. Two Nova-3 finals gained a period alongside other changes. This sample gives no reason to relax authorization. [Turn matching](test/recall.test.ts) keeps both periods and question marks significant. Only speculative memory lookup can ignore them.

## Remove the cartridge

Switch the call entry to `@rat-stack/voice/off` to refuse new calls. Close active scopes, remove the host bindings and dependency, then delete the package. Remove the unmounted registration and its evidence ledger entry when deleting this workspace. There are no provisioned resources or retained records to migrate.
