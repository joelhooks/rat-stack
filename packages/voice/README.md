# Voice

A host can start synthesizing a reply while a caller is still talking. Only the matching final turn can release the audio, lips and expression cues. If speech resumes, the host cuts that reply and prepares a fresh one.

## One owner per call

Run `openCall` in an Effect scope with a call-specific `VoiceTransport`, `AvatarSink` and `RecallProvider`. The [machine](src/machine.ts) runs through `createEffectActor`. Its snapshot contains the phase and a monotonically increasing reply number. The scope owns the queued media, memory lookup and actor. Nothing persists across calls.

| Phase | Host action | Result |
| --- | --- | --- |
| waiting | `startGreeting()` | Protect the host's opener from interruption. |
| greeting | `greetingPlayed()` after actual playout | Allow the first turn. |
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

The TypeScript host owns room membership, provider clients, sample clocks and device buffers. The cartridge imports no media SDK and makes no network requests. Keep continuous PCM, decoding and rendering outside the edge request path. A future Node worker can connect SIP, bridge and WebRTC rooms through the same port. Use one output owner per room.

- `SttProvider` streams interim, eager, resumed and final transcripts. Profiles cover Flux and a Nova-3 fallback with local turn detection.
- `LlmProvider` receives a frozen cacheable prefix from `makePrompt` and a separate clock, recall and utterance tail. Keep caller data out of the prefix.
- `TtsProvider` streams audio with timed words in seconds. Use one tag router per generation. Send its speech to synthesis and its plain text to captions and visemes. Attach each expression to its aligned batch once. Dialogue and Drama receive spaced square-bracket directions. Inworld receives laugh and sigh. Flash v2.5 receives plain text.
- `VoiceTransport.ready` may wait for capacity. It must never publish. The [reply gate](src/reply-gate.ts) checks ownership and connection after that wait and before each synchronous `play`, `lips` and `affect` handoff. Keep those calls nonblocking. Size the queue for the expected authorization delay. A `full` push can be retried. A `stale` push, including any push after `finish`, must be discarded.
- `clear` must synchronously revoke queued output by reply ID in both sinks. A host that buffers further must check the same ID at the final device or network handoff. The cartridge cannot retract audio already heard. When a sink throws, the call still attempts both clears and completes the requested transition before reporting the defect. An interrupted audible reply emits one `barge_in` after clearing while connected. Canceling a prepared reply sends nothing.
- `AvatarSink` targets the admitted playback connection. Affect v1 uses a per-call sequence starting at one, at most 400 UTF-8 bytes and a lifetime up to 3,000 ms. The only kinds are listening, thinking, speaking, barge_in, laugh, sigh and whisper. Lip bytes are opaque in this slice. The later codec owns alignment, terminal packets and silence trimming. Keep rendering and inference off the callback path and measure the 26 ms p95 frame budget on the device.

## Private diagnostics and evidence

`voiceCapabilities(session)` binds five read-only checks under `voice.inspect`. The host must supply `Authorize` for the session. The checks cover available services, status, speech profiles, turn equivalence and affect wire validity. They omit identities, allowlists and transcript contents from outputs. No site, CLI, MCP, HTTP or infrastructure mount is installed.

Run `pnpm --filter @rat-stack/voice test`. The [bounded model](spec/Voice.spock) explores two reply IDs, delayed publication, trust and outages. [Trace replay](test/voice-spec.test.ts) checks the four counterexamples against the real actor. [Generated histories](test/machine.model.test.ts) and [delayed publishers](test/playout.test.ts) exercise the same ports under controlled time. The [synthetic recording](test/contracts.test.ts) uses 1,600 and 320 samples from a loopback session. Remote audibility stays unknown until a receiver reports it. No live provider, room server or avatar timing claim follows from these tests.

## Remove the cartridge

Switch the call entry to `@rat-stack/voice/off` to refuse new calls. Close active scopes, remove the host bindings and dependency, then delete the package. Remove the unmounted registration and its evidence ledger entry when deleting this workspace. There are no provisioned resources or retained records to migrate.
