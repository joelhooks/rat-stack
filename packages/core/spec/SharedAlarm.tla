-------------------------- MODULE SharedAlarm --------------------------
EXTENDS Naturals
CONSTANT Bug

VARIABLES retry, retention, cleanup, alarm, online, op, target, deadline, captured

Names == {"retry", "retention", "cleanup"}
Times == 1..3
due == [retry |-> retry, retention |-> retention, cleanup |-> cleanup]
durable == <<retry, retention, cleanup, alarm>>
Store(ds) == retry' = ds["retry"] /\ retention' = ds["retention"] /\ cleanup' = ds["cleanup"]
pending == <<op, target, deadline, captured>>

Earliest(ds) ==
  LET active == {ds[n] : n \in Names} \ {0}
  IN IF active = {} THEN 0 ELSE CHOOSE t \in active : \A d \in active : t <= d

Update(ds, action, name, at) ==
  IF action = "cancel" /\ name = "retry"
  THEN [ds EXCEPT !["retry"] = 0, !["cleanup"] = 1]
  ELSE [ds EXCEPT ![name] = at]

Idle == op = "idle" /\ target = "none" /\ deadline = 0 /\ captured = 0
Reset == op' = "idle" /\ target' = "none" /\ deadline' = 0 /\ captured' = 0

Init ==
  /\ retry = 0 /\ retention = 0 /\ cleanup = 0 /\ alarm = 0
  /\ online = TRUE /\ Idle

Begin(action, name, at) ==
  /\ online /\ op = "idle"
  /\ op' = action /\ target' = name /\ deadline' = at
  /\ captured' = Earliest(Update(due, action, name, at))
  /\ UNCHANGED <<durable, online>>

Schedule == \E n \in Names, t \in Times : due[n] # t /\ Begin("schedule", n, t)
Complete == \E n \in Names : due[n] > 0 /\ Begin("complete", n, 0)
Cancel == \E n \in Names : due[n] > 0 /\ Begin("cancel", n, 0)

Compete ==
  /\ online /\ op # "idle"
  /\ \E n \in Names, t \in Times :
       /\ n # target /\ due[n] # t
       /\ Store([due EXCEPT ![n] = t])
       /\ alarm' = Earliest(due')
  /\ UNCHANGED <<pending, online>>

Commit ==
  /\ online /\ op # "idle"
  /\ Store(Update(due, op, target, deadline))
  /\ alarm' = CASE Bug = "overwrite" /\ op = "schedule" -> captured
                [] Bug = "clear" /\ op = "complete" -> 0
                [] Bug = "strand" /\ op = "cancel" /\ target = "retry" -> Earliest([due' EXCEPT !["cleanup"] = 0])
                [] OTHER -> Earliest(due')
  /\ Reset
  /\ UNCHANGED online

Crash ==
  /\ online /\ online' = FALSE
  /\ Store(IF Bug = "split" /\ op = "schedule"
            THEN Update(due, op, target, deadline) ELSE due)
  /\ Reset
  /\ UNCHANGED alarm

Restart ==
  /\ ~online /\ online' = TRUE
  /\ alarm' = IF Bug = "forget" THEN 0 ELSE alarm
  /\ UNCHANGED <<retry, retention, cleanup, pending>>

Next == Schedule \/ Complete \/ Cancel \/ Compete \/ Commit \/ Crash \/ Restart

TypeOK ==
  /\ due \in [Names -> 0..3] /\ alarm \in 0..3
  /\ online \in BOOLEAN /\ (~online => Idle)
  /\ op \in {"idle", "schedule", "complete", "cancel"}
  /\ target \in Names \cup {"none"} /\ deadline \in 0..3 /\ captured \in 0..3

EarliestObligationArmed ==
  \A n \in Names : due[n] > 0 => alarm > 0 /\ alarm <= due[n]

NoStrandedObligation ==
  (alarm = 0) = (\A n \in Names : due[n] = 0)
====
