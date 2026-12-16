# One alarm for several obligations

A Durable Object has one alarm. If retention is due at 1 and a retry is due at 2, writing the retry deadline last would wake the object too late. Completing the retry must leave the retention alarm armed.

The object owns the durable deadlines and the alarm. Each writer applies its change to the latest obligations, calls [`reconcileAlarmDeadline`](../src/shared-alarm.ts), and commits the obligations and alarm together. The helper takes a record keyed by obligation name. Each active entry needs a positive safe integer `deadline`. Completed and cleared entries contribute nothing.

| Result | Writer action |
| --- | --- |
| Success with `Some(deadline)` | Arm at the earliest active deadline. |
| Success with `None` | Clear the alarm. No work remains. |
| Schema failure | Abort the update. Keep the previous obligations and alarm together until the invalid input is fixed. |

## Bounded check

[SharedAlarm.tla](SharedAlarm.tla) tracks retry, retention and cleanup. Each deadline is 1, 2 or 3. Zero represents inactive work or an unarmed alarm. The [baseline](SharedAlarm.cfg) generated 12,441 states, reached 1,928 distinct states at depth 7 and finished with zero queued. The [runner](../../spec/src/runner.ts) requires an empty queue for `checked`.

`EarliestObligationArmed` requires a positive alarm no later than every active deadline. `NoStrandedObligation` requires an alarm exactly when at least one obligation is active. Both hold while the object is offline.

`Schedule`, `Complete` and `Cancel` stage one change. Cancelling a retry also schedules cleanup at 1. While the change waits, `Compete` can schedule or reschedule a different obligation repeatedly. `Commit` applies the staged change to the current deadlines and derives the alarm in the same atomic step. A crash discards staged work. Restart preserves every committed deadline and its alarm.

| Weakened configuration | First failure | Invariant |
| --- | --- | --- |
| [CompetingOverwrite](SharedAlarmCompetingOverwrite.cfg) | A stale plan arms at 2 after another writer committed an obligation due at 1. | `EarliestObligationArmed` |
| [ClearWhileOtherActive](SharedAlarmClearWhileOtherActive.cfg) | Completing one obligation clears the alarm while another is active. | `EarliestObligationArmed` |
| [CancelStrandsCleanup](SharedAlarmCancelStrandsCleanup.cfg) | Cancelling a retry omits the new cleanup deadline from reconciliation. | `NoStrandedObligation` |
| [CrashBeforeArm](SharedAlarmCrashBeforeArm.cfg) | A crash exposes an obligation before its alarm is committed. | `NoStrandedObligation` |
| [RestartClearsAlarm](SharedAlarmRestartClearsAlarm.cfg) | Restart drops a competing writer's committed alarm. | `NoStrandedObligation` |

## Replay and limits

The [Effect suite](../test/shared-alarm-spec.test.ts) pauses a fiber at a Deferred barrier before publication. The trace can interleave a competing write, release the fiber or interrupt it. With each fault enabled the replay must match the counterexample. With the guard restored it must diverge at the violating step. A separate property checks the helper against sorted deadlines for arbitrary numbers of obligations.

```sh
pnpm --filter @rat-stack/spec build
pnpm --filter @rat-stack/core test test/shared-alarm-spec.test.ts
```

This is a bounded safety check of an atomic writer protocol and a pure calculation. It assumes a storage transaction that can commit the alarm and obligations together. It does not test a deployed Durable Object, alarm firing, eventual completion, fairness or wall-clock precision.
