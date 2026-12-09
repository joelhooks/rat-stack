# Alarm on what must balance

**Applies when:** adding a lifecycle that starts, ends, delivers, or retries work, or choosing what to monitor in production.

State each lifecycle's balance as an invariant, for example started = closed + failed and delivered = closed. Alarm on the imbalance. The alarm never blocks the work.

**Why:** A duplicate or a lost event can pass every unit test and still show up as one imbalance.

**Example:** The Effect Days 2026 workshop states both balances for every timed run. A duplicate webhook delivery passes the test suite and shows only as received greater than closed ([exercise](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/docs/workshops/afternoon/exercises/2-telemetry.md#L7-L10), [balances](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/docs/workshops/afternoon/exercises/2-telemetry.md#L85-L95), [the duplicate](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/docs/workshops/afternoon/exercises/2-telemetry.md#L105-L109)).

**rat-stack today:** rat-stack exports no metrics and runs no balance monitors. The analytics standard "exactly one event per response" is a balance to state this way.

**Held by:** review. Pair each balance with a [model test](/lore/model-based-testing) that checks the same invariant before deploy.
