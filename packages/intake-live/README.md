# Live intake adapters

`@rat-stack/intake-live` implements the intake ports from `@rat-stack/core/intake` for signup applications: tickets, sealed event storage and abuse scoring. The [interest cartridge](../interest/README.md) composes it.

`intakeLiveLayer(settings)` provides three services:

- **`IntakeTicket`** mints and checks HMAC tickets. Each ticket binds to one submission through `TicketBindings`.
- **`IntakeEvents`** encrypts each statement's result with a key per contact before storing it through `IntakeVault`. Erasing a contact calls the vault's erase operation. Pass `events` to mirror statements to a second sink.
- **`AbuseScore`** combines local code signals with a TypeSafe judgement. It redacts emails, phone numbers and links from the answers before sending them. Without an API key it uses code signals alone. If the scorer fails, the application is held for review.

The caller supplies `interests(name)`, a Durable Object stub that stores vault rows and ticket bindings, plus the token secret and an optional TypeSafe key.

`@rat-stack/intake-live/basin` exports `IntakeBasin({ name })`. It declares a [Basin](../basin/README.md) stream and Iceberg sink for the intake table, and provides `IntakeEvents` and `IntakeBackfill`. Those rows leave the sealed vault, so treat the bucket as private contact data.

## Check

Run `pnpm --filter @rat-stack/intake-live test`.

## Remove it

This is a library, so it has no entry in the cartridge catalog. `packages/interest` and `apps/site/src/site-tickets.ts` import it. Follow the [interest removal steps](../interest/README.md#remove-the-cartridge) and replace the site's page tickets before deleting this package. The interest cartridge owns the Durable Objects and erasure records. Decide separately what happens to any intake bucket and catalog.
