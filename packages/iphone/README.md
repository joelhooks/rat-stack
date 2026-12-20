# iPhone read cartridge

`iphoneReadSurfaces` projects three reads through caller MCP and caller Code Mode: `iphone_screenshot`, `iphone_accessibility_tree` and `iphone_current_app`. It does not mount HTTP, CLI, RPC, the public site, or any act surface. `status` and `listApps` are adapter operations, not tools. The act methods reserve the adapter signature only; the fake refuses them. The cartridge does not own the phone line, sign-ins or purchases.

## Host boundary

The gateway authenticates the request and returns an opaque caller ID. Supply `IphoneSessions` from the gateway's current session records. A caller ID must not be reused or reassigned to a different served person. The gateway, not tool arguments, supplies the class `shitrat-session` and served-person ID. The caller kit checks authorization at discovery and invocation. There is no device-grant table.

Supply `IphoneAudit` from the host's private audit sink. Its one record per admitted read includes the caller ID, action, start time in Unix milliseconds and outcome. Transport and authorization refusals before handler entry are not device reads. The read's audit span contains only the outcome; execution inside the driver and sink is not traced by the cartridge. Keep the mount out of content-recording middleware and never log driver inputs, payloads, parser defects or outputs. Authentication and session-revocation logs belong to the gateway.

Implement `IphoneDriver` from `@rat-stack/iphone/driver`. The cartridge defaults omitted `wake` to no wake and asks for status first. The adapter must enforce no wake at the device boundary too, including a lock between status and the read. If a transport only offers auto-unlocking reads and cannot guarantee this, return `Unavailable` rather than attempting a read. Status never wakes the phone. When `wake: true` the caller has opted in to the driver's wake policy.

Use the exported schemas at the adapter boundary. Parse provider text there and return only the typed failures without provider text. Never infer ownership from display names, app names, a mutable selected user or the requesting person. Mark content `Unknown` when ownership cannot be established, including content that covers more than one person. `NonPersonal` requires positive evidence. `Owned` requires the same stable person ID the gateway uses, independent of the request. For the tree, classify each row with its full context, including notifications and photos. Filter or classify credential material that the cartridge's text scrub cannot recognize (including split tokens, non-numeric codes with no context and text cut by the provider). The cartridge's scrub is defense in depth, not proof of provenance.

Before returning `Verified` for a screenshot, prove the image and the full-screen safety observation refer to the same frame. Password or verification sheets produce `SensitiveSheet` without an image, even for a crop that excludes the sheet. With missing, stale, incomplete or ambiguous evidence, return `Unverified`, not a speculative image. Do not disclose a frame containing visible credentials or verification codes even to its owner. For the foreground app, classify its identity for disclosure too. Driver-only metadata is never part of tool output.

Run the versioned [adapter vectors](vectors/read.v1.json) on a test phone with synthetic fixtures before enabling a host mount. Record observations and typed outcomes, not screens or credentials. A unit test passing against the fake does not prove safe no-wake operation or same-frame capture with a real driver.

## Remove the cartridge

Remove the `iphoneReadSurfaces` mount and the three provided services from the consuming gateway, then drop its dependency on `@rat-stack/iphone` and delete `packages/iphone`. Nothing is provisioned, so teardown does not touch a device or data. The public site and CLI never import it; the repository removal matrix checks them with the package absent.
