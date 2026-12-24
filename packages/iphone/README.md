# iPhone cartridge

`iphoneReadSurfaces` still projects only `iphone_screenshot`, `iphone_accessibility_tree` and `iphone_current_app`. To add guarded acts and the composed location read, explicitly mount `iphoneSurfaces`. It adds `iphone_launch_app`, `iphone_tap_element`, `iphone_press_button` (Home only), `iphone_restore_foreground` and `iphone_person_location`. Both mounts use caller MCP and caller Code Mode for authenticated `shitrat-session` principals. Neither mounts HTTP, CLI, RPC, WebMCP or a public site. `status`, `listApps` and the original low-level act methods remain adapter-only. The cartridge does not own the phone line, sign-ins, sharing, payment, purchases or directions.

## Host boundary

The gateway authenticates the request and returns an opaque caller ID. Supply `IphoneSessions` from the gateway's current session records. A caller ID must not be reused or reassigned to a different served person. The gateway, not tool arguments, supplies the class `shitrat-session` and served-person ID. The caller kit checks authorization at discovery and invocation. The cartridge checks the same session and served person again after reading, before returning content. There is no device-grant table.

Supply `IphoneAudit` from the host's private audit sink. Its one record per admitted operation includes the caller ID, action, start time in Unix milliseconds and outcome. Transport and authorization refusals before handler entry are not device reads. Mount MCP with `iphoneSurfaces(authenticate).mcp(serverLayer)` (or `iphoneReadSurfaces` for existing read-only consumers), using a dedicated MCP server Layer. This wraps server tracing at the transport boundary; Code Mode execution applies the same filter. Both export only the outcome span, with no parent or links. Keep the mount out of content-recording middleware and never log driver inputs, payloads, parser defects or outputs. Authentication and session-revocation logs belong to the gateway.

Implement `IphoneDriver` from `@rat-stack/iphone/driver`. The cartridge defaults omitted `wake` to no wake and asks for status first. The adapter must enforce no wake at the device boundary too, including a lock between status and the read. If a transport only offers auto-unlocking reads and cannot guarantee this, return `Unavailable` rather than attempting a read. Status never wakes the phone. When `wake: true` the caller has opted in to the driver's wake policy.

Use the exported schemas at the adapter boundary. Parse provider text there and return only the typed failures without provider text. Never infer ownership from app names, a mutable selected user or the requesting person. A display name establishes ownership only through the host's attested person-to-name mapping and an exact, unique visible row match. Mark content `Unknown` when ownership cannot be established, including content that covers more than one person. `NonPersonal` requires positive evidence. `Owned` requires the same stable person ID the gateway uses, independent of the request. Ownership can also come from a host attestation: for example, the host maps a stable person ID to an exact People row name for this device. If the host cannot establish that mapping and verify one matching row, fail closed. This accepts a same-name risk: if the attested person stops sharing and a different person with the same name is the only remaining match, the adapter cannot tell them apart. For the tree, classify each row with its full context, including notifications and photos. Filter or classify credential material that the cartridge's text scrub cannot recognize (including split tokens, non-numeric codes with no context and text cut by the provider). The cartridge's scrub is defense in depth, not proof of provenance.

Before returning `Verified` for a screenshot, prove the image and the full-screen safety observation refer to the same frame. Password or verification sheets produce `SensitiveSheet` without an image, even for a crop that excludes the sheet. With missing, stale, incomplete or ambiguous evidence, return `Unverified`, not a speculative image. Do not disclose a frame containing visible credentials or verification codes even to its owner. For the foreground app, classify its identity for disclosure too. Driver-only metadata is never part of tool output. The JPEG wire schema bounds the input to 4–1,398,100 standard base64 characters (at most 1,048,575 decoded bytes). The cartridge decodes it and requires the `FF D8 FF` JPEG prefix. Bad encoding, size, or prefix returns `Unavailable`. The prefix is not a full image decode or evidence about what the image contains.

Run the versioned [adapter vectors](vectors/read.v1.json) on a test phone with synthetic fixtures before enabling a host mount. From `@rat-stack/iphone/conformance`, decode the suite using `IphoneReadVectors` and pass it to `runIphoneReadVectors` with a fixture opener. Prepare the fixture described by each case, supply its driver, and expose per-case capture and unlock counts through `observe`. For element cases, place the target row first. A case passes when its `failures` list is empty. The runner reports case IDs and mismatched field names, not screens or credentials. The fake proves the runner and port behavior; it does not prove no-wake or same-frame behavior on a phone.

## Guarded adapter operations

Every `IphoneDriverService` adapter must implement `inspectAct`, `commitAct`, and `personLocation`, even when the host mounts only the read surfaces. `commitAct` is the only write on the driver port. A read can still unlock the phone with `wake: true` if the host allows it. The Mini adapter is the only implementer.

- `inspectAct(input: typeof ActInspection.Type): Effect.Effect<typeof ActObservation.Type, DriverFailure>`: inspect the frontmost surface without acting. Return a classified alert and its exact visible button names, or an opaque revision and the complete set of candidates for `target`. The adapter may return a larger candidate set, but must not omit a possible match. Mark incomplete or truncated evidence instead of guessing. For non-taps the candidate set may be empty. An unknown alert is still an alert.
- `commitAct(input: typeof ActCommit.Type): Effect.Effect<typeof ActReceipt.Type, DriverFailure | SystemAlert>`: apply the one command only if its revision still denotes the same verified foreground, alert or unique element. The adapter owns that check at the write boundary, including physical interaction and other sessions. Never use a coordinate or partial-match fallback, reinterpret an app as a URL, or execute a command behind an alert. If a new alert replaces the observation, return `SystemAlert` with kind only; if the transport cannot prove freshness or uniqueness, return `Unavailable` without acting. `Atomic` means the transport verified the target and acted in one step. Use `PostVerified` when the adapter acts, then re-reads and confirms the expected effect. Use `PostMismatch` when it acts, the re-read does not match, and the adapter restores the foreground. Post-verification does not replace the pre-act authorization and target checks. An accepted reply is not evidence that a process with a lost reply is safe to retry.
- For a `TapElement` target, the `revision` from `inspectAct` must also cover the target's on-screen region: its frame, and a digest of the pixels inside that frame. Take the pixels from the same frame the candidates came from. If you cannot tie the two together, return `Unavailable`. At the write boundary `commitAct` recomputes both and returns `Unavailable` without acting if either differs. The label and frame can stay the same: a pixel change in the region is enough to refuse. This catches a different row scrolled under the same label, a sheet sliding in, or a button redrawn as destructive. The caller has to inspect again, so a target that keeps animating keeps refusing. Keep the digest inside the opaque revision and out of logs. The rule comes from [Mobile Dive](https://github.com/PallavAg/mobile-dive/blob/ca2f037f194a13f944d14a04ac4c5ce47e7e67c9/Docs/Architecture.md#your-own-mix) (PallavAg, Apache 2.0): "A tap is refused if that part of the screen changed since the picture." No code was copied.
- The cartridge checks the exact kind and label, then checks the one candidate's visibility. It refuses restricted labels before any driver call. The text fence covers the supported UI vocabulary, not arbitrary translations or custom labels. The adapter must also refuse controls whose actual action falls outside the tier, or cannot be established, even if the displayed label looks innocuous. The caller may allow a classified location-permission alert, but the cartridge will only dismiss it using one uniquely named negative button (`Cancel`, `Don’t Allow`, or `Don't Allow`). It then inspects again and never dismisses a second alert in the same call. Unknown kinds are never dismissible.
- The cartridge checks the active session before each commit, including dismissal. Once an act commits, it returns the adapter's receipt unchanged even if the session is revoked before delivery. It audits `PostMismatch` separately from success and stops after a dismissal returns `PostMismatch`, without issuing the requested command. Do not retry on the strength of a mismatch receipt: restoring the foreground does not undo an act. The receipt contains no private data. A later command needs a fresh authorization check.
- Store the verified pre-act foreground for the caller on the adapter, before the first accepted non-dismissal act. Preserve it across subsequent acts. Restore only that caller's checkpoint, consume it after verified restoration, and discard it on session end. If the checkpoint is missing or no longer safe to restore, fail closed. Never disclose another caller's foreground, or an app identity in a receipt. No act or restore point is provisioned by rat-stack.
- `personLocation(input: typeof PersonLocationInput.Type): Effect.Effect<typeof ClassifiedPersonLocation.Type, DriverFailure | SystemAlert | AmbiguousElement | IncompletePeopleTree>`: capture foreground, open the people list, identify exactly one row using the host's stable person-to-row mapping, and read the row and map without selecting it by default (`select: false` or omitted). With `select: true`, select that row to read live freshness and a street-level map near the pin. Leave the row unselected after a selected read so the next unselected read sees comparable data. Restore the previous foreground before returning on success or failure. Keep this flow serialized against other phone operations; clean up on interruption and suppress the payload if restoration fails. The input identifies the requested person; it is not evidence of row ownership. Resolve the **observed** row identity back to that mapping. A host attestation supplies the name to match, not a name from the caller. Compare the complete People row name after NFC normalization, never by prefix or substring. No matching row or unverified ownership returns driver `Unknown` without a payload; the caller sees `PrivateContent`. Duplicate matching rows return the content-free `AmbiguousElement` failure before selection. Never select any other row. A frontmost system alert is not dismissed by this read. The cartridge checks the session again after the adapter returns. If that check refuses the result, the caller gets `PrivateContent` and no location data. The adapter has already restored the foreground either way.
- Owned location returns `{ city, region, freshness, features, streets, observedAt }`, with optional `area` on selected reads. Freshness is `{ _tag: 'Now' }`, `{ _tag: 'MinutesAgo', minutes }`, or `{ _tag: 'Live' }`. `observedAt` is capture time in Unix milliseconds, not a time inferred from freshness. Features contain only `{ label, distancePx }` from map points near the pin. Return them nearest first, at most four, with ties in tree order. Street strings are OCR lines from that map area, with UI chrome removed. No coordinates, screenshots or row label leave the adapter. The cartridge checks ownership against the current served person and scrubs verification codes in textual fields before output. Do not log the map or retain captures for telemetry.

Decode [`vectors/act-location.v2.json`](vectors/act-location.v2.json) with `IphoneActionVectors`, then call `runIphoneActionVectors(vectors, { verification }, open)` from `@rat-stack/iphone/conformance`. The v1 file stays available at its original export path; the current runner decodes v2. On a physical phone pass `includeSimulationOnly: false` alongside `verification`. The runner omits cases marked `simulationOnly: true` before opening fixtures. Omitting the option runs every case.

Pass `verification: "atomic"` only when the transport verifies the target and acts in one step. The runner then requires an `Atomic` receipt for each successful act. Pass `verification: "post"` when the transport acts and then confirms the effect in a separate read. The runner requires `PostVerified` and rejects `Atomic` as an overclaim. The vectors mark successful acts as `Verified` so both hosts run the same cases. `PostMismatch` stays explicit and means the same thing in both modes.

The opener prepares a synthetic fixture and supplies its driver. It reports two ordered traces: `attempts` records each guarded command actually attempted, even if refused, and `commands` records completed commands, including ones whose readback mismatched. Report the target the adapter actually acted on, including element kind and label or the exact alert button, not a copy of the expected trace. The runner compares both traces, each step result (including the receipt's `verification`), the location payload for the requested `select` mode, and the final foreground. For `owned-live-location-with-ocr`, configure an unselected map and a distinct selected map so an omitted `select` after a selected read exercises cleanup. For `post-mismatch-launch` and `post-mismatch-alert-dismissal`, simulate a post-act mismatch and restore the foreground. Keep the original command in the completed trace, not the adapter's internal cleanup. Run the suite only against synthetic fixtures. For `operation-fault-*` cases, start in `test.origin` with an unlocked phone, a unique nonpersonal `Details` button, and no blocking alert during inspection. Inject the named one-operation failure at guarded commit (for launch, tap, Home and restore) or at the location read. For the `SystemAlert` fault, report `LocationPermission`. Leave the foreground and completed command list unchanged, and keep the final `currentApp` observation healthy. Use an other-owned `Details` button for `other-owned-details-button`. For `target-region-repainted-before-commit`, start like the operation-fault cases but inject no failure. After inspection and before the guarded commit, repaint the pixels inside the `Details` button's frame once, leaving its label and frame alone. The adapter must find the change itself and return `Unavailable`. The runner checks both the failure tag and the alert kind. These vectors prove the contract against the fake, not that a particular transport can enforce the atomic act or restoration guarantees.

### Shared People and full labels

On the map, strip a trailing `,Map pin` or `, Map pin` from each pin label. Normalize the remaining name to NFC, then require exact equality with the attested name. This is stricter than a prefix match: `Test Friend Jr` cannot match `Test Friend`. A pin cannot stand in for an absent or shortened People row. Matching pins at most 40 screen points apart (straight-line distance) denote one pin; matching pins farther apart return `AmbiguousElement`. Real pins do not show a city.

If the row starts selected, tap the People tab to clear it before reading `<city>, <region>`. Keep the city and region from that unselected row. A place string must have exactly two comma-separated parts; an unselected city or region cannot be blank. After selection, wait for `<area>, <city>`. If the selected row is Live and has its own pin but its place text still exactly matches the original `<city>, <region>` at the selected-text deadline, return the location without `area`. Never parse the original text as an area. Otherwise require `<area>, <city>` with the same city after NFC normalization. Include only nonblank area text. Return driver `Unknown` for any other place text, a missing target row or pin, or a deadline without Live.

Verify the target row and its own pin, not the whole tree: the map can move after Live. Refuse if the city changes after Live. If only the area changes, use the area from the capture you return.

Take one initial tree read and at most five re-reads that count toward the cap. Incomplete trees count, including while waiting for Live. Complete looks while waiting for the selected place text do not count. Do not repeat the tap. Never use an incomplete tree as evidence. If the last tree at the deadline or re-read limit is incomplete, refuse with `IncompletePeopleTree` and restore the foreground, even if an earlier tree was complete.

Settle on the first pair of consecutive complete Live reads with the same **non-empty set of feature labels**, regardless of their order. The first look can be from the wait for selected text; the second must have verified place text. An incomplete read breaks the pair. Two featureless reads never settle. After the place text switches, if features are still absent, spread the remaining looks across the time left so late features can appear before the cap. Do not compare streets: consecutive OCR captures can share some lines but not all. Return the second capture, including its feature distances and its streets after filtering. If features never settle and the last look at the deadline or re-read limit is complete and verified, return that capture and record `deadline`, not `settled`.

Keep the receipt free of map text. Do not sleep for a guessed settling time. Tap the People tab to clear selection before restoring the prior foreground, including after refused reads. Tapping the selected row again opens a card and removes the row from view.

Use `matchesPeopleRow`, `matchesMapPin`, and `filterPeopleMapText` from `@rat-stack/iphone/people` in the adapter. The filter drops a street or feature label if it contains a word from another person's name. It tokenizes letters and digits, keeps combining marks with their tokens, and matches a name with no such tokens as a whole string. If city or region contains a name match, return driver `Unknown`: neither field can be omitted. If only `area` contains another person's name, omit `area` and return the rest. Do not put other rows' names, pins or text in logs, evidence, receipts or errors.

The additional v2 fixtures use only synthetic People rows and labels. Fixture clocks start the selected read at `observedAt: 5000` and use a 100 ms deadline unless specified below. Map offsets are relative to Live; Live is immediate unless noted. These times configure the fixtures, not production waits.

| Fixture | Setup |
| --- | --- |
| `shared-people-list` | In order: Test Friend Jr, Test Friend (attested), Sample Neighbor. Show the Jr pin before the exact pin. Put `Jr Crescent` and `Neighbor Street` next to the selected pin as OCR lines. Only `Example Avenue` survives. |
| `canonically-equivalent-name` | Attest composed `Test Friénd`; use the decomposed equivalent in the row and pin. |
| `duplicate-person-rows`, `no-matching-person-row` | List two exact matches, or list only `Test Friend Jr` and `A Test Friend` for attested `Test Friend`. Neither case selects a row. |
| `long-label-complete-in-tree` | Shorten the displayed text after 60 characters. Keep the full button label in the accessibility tree and mark that tree entry complete. |
| `other-person-pin-only` | Select the attested Test Friend row; show only the Test Friend Jr pin. |
| `coincident-person-pins`, `nearby-person-pins`, `separated-person-pins` | Show two exact `Test Friend,Map pin` labels for the unselected row, at the same point, 40 points apart (24 × 32), or farther apart (30 × 30). |
| `away-without-pin` | Leave the attested row unselected and provide no pin. |
| `delayed-live`, `past-live-deadline` | After selection, transition to Live before the adapter deadline or only after it. The fake uses virtual time: 50 ms and 150 ms with a 100 ms deadline. These are fixture times, not production limits. |
| `recover-after-unknown`, `recover-after-ambiguity`, `recover-after-deadline` | After the first outcome, make a single healthy row with its exact pin available for the next read. Both operations must restore the foreground. |
| `shortened-row-name`, `offscreen-attested-row` | Keep the exact pin visible, but show only a clipped row label or no visible attested row. |
| `pin-without-visible-row` | Show the attested row and pin, with the Jr pin but no visible Jr row. Ignore the Jr pin. |
| `different-pin-cities` | Marked `simulationOnly: true`. Place two exact pins 40 screen points apart with different synthetic cities. Skip on a physical phone with `includeSimulationOnly: false`. |
| `selected-row-area-city`, `selected-row-city-mismatch` | Start with `Sampleton, Cedar County`. On selection show `Juniper District, Sampleton` or `Juniper District, Fableton`. Preserve the unselected city and region and include `Juniper District` for the first case. Refuse the second without a location payload. |
| `unselected-row-hides-area`, `selected-row-no-area`, `selected-row-other-name-in-area` | Keep area available only after selection, display a blank area, or display `Neighbor District` alongside a visible `Sample Neighbor` row. All three reads return the location without `area`. |
| `selected-row-opens-card-on-retap` | After selection, tapping the same row opens its card instead of clearing it. The People tab clears it. Follow the selected read with an unselected read and verify the original foreground. |
| `people-starts-selected` | Enter with `Juniper District, Sampleton` already selected. Clear it once before reading `Sampleton, Cedar County`; do not select a row. |
| `selected-row-nfc-city`, `row-place-extra-parts`, `selected-row-place-extra-parts`, `row-place-missing-region` | Compare composed `Caféton` with the canonically equivalent decomposed spelling. Refuse extra comma parts in either form and an empty unselected region. |
| `selected-row-area-code` | Provide `Gate 746291, Sampleton` after selection. The caller receives `Gate [redacted]` as the area. |
| `selected-row-text-delayed`, `selected-row-text-past-deadline`, `selected-row-text-unchanged` | Start Live and pinned with `Sampleton, Cedar County`. Switch to `Juniper District, Sampleton` at 30 ms, at 120 ms, or never. Only the first read returns `area`. The other two return the original city and region at the 100 ms deadline. |
| `selected-row-text-changes-to-invalid` | At 30 ms change the text to `Sampleton,  Cedar County` (two spaces). At the deadline this is neither the exact original text nor `<area>, Sampleton`. Return `Unknown`. |
| `live-map-settles-during-motion` | Live at 50 ms. At offsets 0/10/20/30/40 ms, move frames and unrelated map text. Each pair of consecutive looks shares `Example Avenue` but differs in the other OCR lines. The first three looks have no features. The last two show the same five labels in different orders, at different distances, with a tie at 19 px. Return the four nearest, ties in tree order, from the 40 ms capture. Return the 40 ms capture with `Neighbor Road` filtered out for the other visible row `Sample Neighbor`. |
| `live-map-label-deadline` | Live at 50 ms. Keep changing feature labels in complete trees at offsets 0/20/40/60 ms. Return the 40 ms capture with `Alder District`, not the one beyond the deadline. |
| `live-map-loses-target-pin`, `live-map-row-city-changes`, `live-map-row-disappears` | Read at offsets 0 and 10 ms. In the second tree remove the target pin (leaving a different pin), change the target row city, or remove the target row. Refuse even if the labels match. |
| `live-map-row-area-changes` | At offset 10 ms, replace `Juniper District, Sampleton` with `Alder District, Sampleton`. Settle on that second look and return `Alder District`. |
| `live-map-tree-cap-includes-pre-live` | Read five incomplete trees at 0/10/20/30/40 ms after selection, before Live at 50 ms. The sixth look is complete and Live. Return it with `deadline` without reading the seventh tree, which would settle the pair. |
| `live-map-pairs-across-selected-text` | Live immediately. Six complete looks at 0–50 ms still show `Sampleton, Cedar County`. Do not charge them to the cap. The last waiting look shows `Fixture Library`; at 60 ms the text switches to `Juniper District, Sampleton` and `Fixture Library` remains. Settle on that first look with the new text, even though it is the seventh actual tree read. |
| `live-map-spreads-featureless-reads` | Live with selected text immediately. In a 100 ms window, features appear at 65 ms and persist. A burst at 10 ms intervals spends all six looks by 50 ms. Spread the featureless looks across the remaining time and settle once two complete looks show `Fixture Library`. The fake samples at 0/20/40/60/80/90 ms. The vector checks settlement in the time window, not that exact cadence. |
| `live-map-tree-recovers`, `live-map-tree-stays-incomplete` | Read every 10 ms from offset 0. The recovery scene starts with four incomplete trees, then two complete matching ones at 40 and 50 ms. The other scene has no complete tree and refuses on the sixth read despite a seventh incomplete fixture frame at 60 ms. Neither repeats the tap. |
| `live-map-tree-gap` | Complete, incomplete, complete, complete at 0/10/20/30 ms. All complete trees match. Settle at 30 ms, not 20 ms. |
| `live-map-tree-short-deadline`, `live-map-tree-last-incomplete` | With a 15 ms deadline, read at 0 and 10 ms. The second is incomplete in both cases; the first is incomplete or complete, respectively. Refuse before the complete tree at 20 ms. |
| `live-map-tree-alternates` | Alternate complete and incomplete trees every 10 ms through 50 ms. Two additional complete trees are available at 60 and 70 ms. Refuse after the sixth read, without reading either later tree. |
| `other-name-in-region`, `other-name-in-city` | Put a word from a different visible person's name in one required field; keep every other map field clean. |
| `numeric-and-emoji-names` | Use a numeric name and an emoji-only name on other visible rows. Repeat each in an OCR line; only `Example Avenue` survives. |

Use the output values in the vectors for synthetic map content and capture time. When a vector has `selectedRows`, the opener must supply an Effect of the zero-based row ordinals actually targeted by selection attempts, in order, even if a tap was refused. Exclude cleanup. An empty trace proves no row was targeted; an absent trace fails the vector. `peopleTabTaps` counts actual taps to clear a pre-existing selection or to clean up after the read, not opening the list. `treeReads` counts actual tree reads after selection, including incomplete looks and complete looks waiting for place text even when those are exempt from the cap. `labelStability` is the ordered trace of actual outcomes for verified map samples (`settled` or `deadline`). If target verification refuses the read, there is no settlement outcome. Missing observations fail when the vector requests them. These counts and traces are conformance evidence, not caller output. `driverLocation: "Unknown"` checks the driver's result separately from the caller's `PrivateContent` failure. `observedAtRange` replaces exact timestamp comparison with an inclusive interval; all other location fields still match exactly. `excludedText` scans literal markers. `excludedNames` scans each name word separately. Both scan serialized `personLocation` results from the driver and caller, caller results for all other steps, error messages for those results, successful guarded commit receipts, cartridge audit records, command traces, and Effect logs emitted while running the steps. The runner sets the minimum log level to `All`, including Debug and Trace. It does not scan other raw driver results, foreground read payloads or span fields. The report names only the failed check, never the matching text. The adapter must separately check logs emitted outside Effect. Run these vectors against the actual adapter before claiming device behavior.

## Tap freshness limits

A targeted tap is refused when the target's pixels changed between inspection and commit. The contract cannot be stronger than the transport, and the Mini adapter measured these limits on 2026-12-22:

- The transport cannot return the accessibility tree and a picture of the same frame. The adapter brackets them: read the tree, capture the target's region, read the tree again, and return `Unavailable` if the foreground app, the target or any element overlapping it differs. A change that reverts between the two tree reads is not caught.
- A repaint after the last capture is not caught. Over 20 taps, the last capture came a median of 257 ms before the touch request (worst 309 ms; an earlier run without the phone-wide lock reached 743 ms). Part of the touch round trip, a median of 288 ms, also passes before the finger lands.
- Every client on the host must hold one phone-wide lock from the first tree read to the touch reply. A client that talks to the device daemon or binary directly, or a person touching the phone, is not held by it.
- A target that keeps animating is refused every time. That is intended.
- Find My taps in `personLocation` have no inspection step, so the adapter runs the bracket twice and taps only if nothing changed between them.

## Failures

Each heading is a failure tag a caller can receive. The steps are for the host. No failure carries phone content.

### `Locked`

The phone was locked and the caller did not pass `wake: true`, or it locked before the operation finished.

Next step: unlock the phone, or have the caller retry with `wake: true` if the host's wake policy allows it.

### `Disconnected`

The adapter lost its connection to the phone or never had one.

Next step: check the cable or network link and that the phone still trusts the host, then reconnect the adapter. If an act was in flight, inspect the phone before sending it again. It may have landed.

### `DeveloperModeOff`

The phone refused automation because Developer Mode is off.

Next step: turn on Developer Mode in Settings under Privacy & Security, restart the phone and confirm the prompt.

### `Unavailable`

The adapter could not prove the operation was safe, or it returned data the schemas reject. Causes include a stale revision, a repainted tap target, a truncated tree, a missing restore point and a bad JPEG.

Next step: have the caller read the screen again and issue a new act. If a still screen keeps refusing, check the adapter for incomplete trees, output that fails to decode, or a region digest taken from a different frame than the candidates.

### `SensitiveSheet`

A password or verification sheet was on screen, so the cartridge returned no image.

Next step: finish or close the sheet on the phone, then take the screenshot again.

### `PrivateContent`

The session is missing, revoked or bound to another person, or the content is not proven to belong to the served person. An unverified screenshot also returns this.

Next step: check the gateway's session record, then the person-to-row mapping and the adapter's visibility classification. Do not relabel content as `NonPersonal` to clear it.

### `SystemAlert`

A system alert was in front, so the requested operation did not run. `kind` says whether the adapter recognized it.

Next step: for `LocationPermission`, have the caller retry the act with that kind in `dismissAlerts`, or answer it on the phone. Location reads never dismiss alerts. An `Unknown` alert always needs a person.

### `RefusedLabel`

The label names a restricted control such as sharing, payment, sign-in or directions. The cartridge refused before calling the driver.

Next step: do it by hand on the phone. Do not map the control to a different label.

### `ElementNotFound`

A complete tree held no element with that exact kind and label.

Next step: have the caller read the accessibility tree and use the kind and label it returns. If the element is off screen, bring it into view first.

### `AmbiguousElement`

Several elements matched the exact kind and label, or a location read found more than one matching People row or separated map pins.

Next step: for a tap, move to a screen where the label is unique. For a location read, remove the duplicate People entry or fix the attested name. Never pick one by position.

### `IncompletePeopleTree`

The People tree was still incomplete at the location read's last look, so the adapter returned no location.

Next step: check that the adapter restored the foreground, then retry once the People list has loaded. If it repeats, check why the transport truncates the tree.

## Remove the cartridge

Remove the `iphoneSurfaces` or `iphoneReadSurfaces` mount and the three provided services from the consuming gateway, then drop its dependency on `@rat-stack/iphone` and delete `packages/iphone`. Nothing is provisioned, so teardown does not touch a device or data. The public site and CLI never import it; the repository removal matrix checks them with the package absent.
