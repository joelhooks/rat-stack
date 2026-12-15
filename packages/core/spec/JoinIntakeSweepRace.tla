---- MODULE JoinIntakeSweepRace ----
EXTENDS Naturals

CONSTANT Guarded

VARIABLES eraser, sweep, marker, indexed, version, selectedVersion

Init ==
  /\ eraser = "start"
  /\ sweep = "start"
  /\ marker = FALSE
  /\ indexed = FALSE
  /\ version = 0
  /\ selectedVersion = 0

MarkPending ==
  /\ indexed' = TRUE
  /\ version' = version + 1
  /\ UNCHANGED << sweep, marker, selectedVersion >>

PreMark ==
  /\ eraser = "start"
  /\ MarkPending
  /\ eraser' = "armed"

StoreMarker ==
  /\ eraser = "armed"
  /\ marker' = TRUE
  /\ eraser' = "stored"
  /\ UNCHANGED << sweep, indexed, version, selectedVersion >>

PostMark ==
  /\ eraser = "stored"
  /\ MarkPending
  /\ eraser' = "marked"

StopBeforePostMark ==
  /\ eraser = "stored"
  /\ eraser' = "stopped"
  /\ UNCHANGED << sweep, marker, indexed, version, selectedVersion >>

DeleteFails ==
  /\ eraser = "marked"
  /\ eraser' = "failed"
  /\ UNCHANGED << sweep, marker, indexed, version, selectedVersion >>

ReturnPending ==
  /\ eraser = "failed"
  /\ eraser' = "pending"
  /\ UNCHANGED << sweep, marker, indexed, version, selectedVersion >>

Select ==
  /\ sweep = "start"
  /\ indexed
  /\ selectedVersion' = version
  /\ sweep' = "selected"
  /\ UNCHANGED << eraser, marker, indexed, version >>

Idle ==
  /\ sweep = "selected"
  /\ ~marker
  /\ sweep' = "idle"
  /\ UNCHANGED << eraser, marker, indexed, version, selectedVersion >>

ReadEmpty ==
  /\ sweep = "idle"
  /\ ~marker
  /\ sweep' = "empty"
  /\ UNCHANGED << eraser, marker, indexed, version, selectedVersion >>

Cleanup ==
  /\ sweep = "empty"
  /\ indexed' = IF Guarded /\ version # selectedVersion THEN indexed ELSE FALSE
  /\ sweep' = "done"
  /\ UNCHANGED << eraser, marker, version, selectedVersion >>

Next ==
  \/ PreMark
  \/ StoreMarker
  \/ PostMark
  \/ StopBeforePostMark
  \/ DeleteFails
  \/ ReturnPending
  \/ Select
  \/ Idle
  \/ ReadEmpty
  \/ Cleanup

ReturnedPendingFindable == eraser = "pending" => (marker /\ indexed)

CrashOrReturnFindable == eraser \in {"stopped", "pending"} => (marker /\ indexed)

====
