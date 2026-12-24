# Keep private data scoped at boundaries

**Applies when:** handling identities, credentials, logs, or analytics, or storing any field that describes a person.

Carry only the data the next boundary needs. Redact credentials and remove sensitive fields before capture or publication.

**Why:** Logs and derived data can outlive the request that exposed them. Backups and exports can outlive a deleted row.

**Example:** `packages/database/src/hyperdrive-postgres.ts` wraps connection strings in `Redacted`. Request capture excludes bodies and every query key it doesn't list.

In telemetry, prefer redaction to disabling. Name server spans `METHOD /route/:template` and redact sensitive headers and params. Turn tracing off only where forwarding telemetry would create more of it. A templated, redacted span still shows latency and failure on the routes where incidents start; a disabled span shows nothing ([Effect Days 2026 workshop](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/src/server/HttpTracing.ts#L17-L87), [naming](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/docs/agents/telemetry.md#L9-L18)).

**rat-stack today:** `privateHttpTracingLayer` in `apps/site/src/http-privacy.ts` disables tracing on private paths, and `privateTracer` discards span attributes. That is the current tradeoff: less leak risk, and no trace evidence on those routes.

## Cartridges that store personal data

Follow [Crypto-shredding](/systems/crypto-shredding). It holds the full standard, the audit of each cartridge, and the Alchemy pin gate. Answer every line in the design, before the first durable write:

- [ ] **Erase path.** Keep the value out of the events, rewrite it, or seal and shred it. Take the first that fits. Say why.
- [ ] **Subject.** Name the opaque random ID for the person. Never use an email, a handle, or an unkeyed hash of one. In a multi-tenant cartridge the subject is `(tenantId, contactId)`, never a bare `contactId`.
- [ ] **Sealed fields.** List each `Domain.Sealed` field. A value that a rule compares, sorts or looks up cannot be sealed.
- [ ] **Plain fields.** List what must survive an erasure: money, counts, state flags, timestamps, and keyed suppression hashes.
- [ ] **Stops.** A sender keeps a tenant stop and an address stop outside the box. Erasure never lifts either, and the send gate checks both.
- [ ] **Subject check.** `decide` refuses another person's box, and a `transitions` rule states the same check.
- [ ] **Keys.** The key store has its own database and backups, apart from the events. Production uses a real `KeyWrap`, never `NoKeyWrap`. `SqlKeyStore` runs on Postgres only.
- [ ] **Restore.** An erasure log lives outside the key store's backups. A restore leaves out everyone erased since the backup.
- [ ] **Reuse.** Declare `true` or `false`. With `true`, the aggregate itself refuses late commands, and a returning person needs new consent and a completed double opt-in.
- [ ] **Snapshots.** Persisted machine snapshots, pending intents and receipts hold sealed values. No guard or fold branches on `box`.
- [ ] **Plain copies.** List each projection, log and export that receives the opened value, and how it is erased.
- [ ] **Provider copies.** Shredding does not reach them. Commit one gated delete intent per provider with the erase, and track each to a recorded outcome under L5.
- [ ] **Tests.** Seal, authorized open, shred, cross-subject and cross-tenant refusal, behavior after the shred, surviving stops, sealed snapshots, provider-delete recovery, and `Verify.model` on the subject rule.

The pinned Alchemy release has no Vault and no `Rewrite`. Until the pin gate opens, keep personal values out of the events, or keep an existing seam. Do not hand-roll a new vault.

**Held by:** `Redacted`; `packages/events/test/capture.test.ts`; `apps/site/test/http-privacy.test.ts`. Review alone holds the checklist.
