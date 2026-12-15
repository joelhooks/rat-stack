------------------------ MODULE JoinIntakeOutbox ------------------------
EXTENDS Naturals
CONSTANTS MaxSeq, Bug

VARIABLES payload, delivery, request, erased, seq, acked, wake, due,
          packet, reply, watermark, indexed, highest, latest, selected, online

facts == <<payload, delivery, request, erased>>
local == <<facts, seq, acked, wake, due>>
remote == <<watermark, indexed, highest, latest>>
network == <<packet, reply, online>>
vars == <<local, remote, network, selected>>

Owed == request \/ delivery
Dirty == seq > acked
Deadline == 2
Retry(p) == IF p /\ Bug = "lateWake" THEN 3 ELSE 1
Arm(p,d) == IF d THEN Retry(p) ELSE IF p THEN Deadline ELSE 0

Init ==
  /\ payload = FALSE /\ delivery = FALSE /\ request = FALSE /\ erased = FALSE
  /\ seq = 0 /\ acked = 0 /\ wake = 0 /\ due = FALSE
  /\ packet = [i \in 1..2 |-> <<0,FALSE>>]
  /\ reply = [i \in 1..2 |-> 0]
  /\ watermark = 0 /\ indexed = FALSE /\ highest = 0 /\ latest = FALSE
  /\ selected = 0 /\ online = TRUE

Commit(p,d,r,e) ==
  /\ seq < MaxSeq
  /\ payload' = p /\ delivery' = d /\ request' = r /\ erased' = e
  /\ seq' = IF Bug = "split" THEN seq ELSE seq + 1
  /\ wake' = Arm(p, seq' > acked)
  /\ UNCHANGED <<acked, due, remote, network, selected>>

SaveDelivery == /\ ~erased /\ ~due /\ Commit(TRUE,TRUE,FALSE,FALSE)
SaveSettled == /\ ~erased /\ ~due /\ Commit(TRUE,FALSE,FALSE,FALSE)
RequestErase == /\ ~request /\ Commit(payload,delivery,TRUE,TRUE)
Remove == /\ payload /\ Commit(FALSE,FALSE,request,TRUE)
Complete == /\ request /\ ~payload /\ Commit(FALSE,FALSE,FALSE,TRUE)

TimePasses ==
  /\ payload /\ ~due /\ due' = TRUE
  /\ UNCHANGED <<facts, seq, acked, wake, remote, network, selected>>

Expire ==
  /\ due /\ payload /\ seq < MaxSeq
  /\ Commit(FALSE,FALSE,request,TRUE)
  /\ Bug # "dropExpiry"

Capture(i) ==
  /\ Dirty /\ ~(due /\ payload)
  /\ packet[i][1] = 0 /\ reply[i] = 0
  /\ packet' = [packet EXCEPT ![i] = <<seq,Owed>>]
  /\ wake' = IF Bug = "noRearm" THEN 0 ELSE Retry(payload)
  /\ UNCHANGED <<facts, seq, acked, due, remote, reply, online, selected>>

Apply(i) ==
  LET n == packet[i][1]
      w == packet[i][2]
      accept == n > watermark \/ Bug = "unordered"
  IN
  /\ online /\ n > 0
  /\ packet' = [packet EXCEPT ![i] = <<0,FALSE>>]
  /\ reply' = [reply EXCEPT ![i] = n]
  /\ watermark' = IF accept THEN IF Bug = "forgetClear" /\ ~w THEN 0 ELSE n ELSE watermark
  /\ indexed' = IF accept THEN w ELSE indexed
  /\ highest' = IF n > highest THEN n ELSE highest
  /\ latest' = IF n > highest THEN w ELSE latest
  /\ UNCHANGED <<local, selected, online>>

Ack(i) ==
  /\ reply[i] > 0 /\ ~(due /\ payload)
  /\ acked' = IF reply[i] = seq \/ Bug = "staleAck" THEN seq ELSE acked
  /\ reply' = [reply EXCEPT ![i] = 0]
  /\ wake' = Arm(payload, seq > acked')
  /\ UNCHANGED <<facts, seq, due, remote, packet, online, selected>>

Crash(i) ==
  /\ packet[i][1] > 0 \/ reply[i] > 0
  /\ packet' = [packet EXCEPT ![i] = <<0,FALSE>>]
  /\ reply' = [reply EXCEPT ![i] = 0]
  /\ UNCHANGED <<local, remote, selected, online>>

ToggleIndex ==
  /\ online' = ~online
  /\ UNCHANGED <<local, remote, selected, packet, reply>>

Select ==
  /\ indexed /\ selected = 0
  /\ selected' = 1
  /\ UNCHANGED <<local, remote, network>>

SelectEmpty ==
  /\ ~Owed /\ selected = 1
  /\ selected' = 2
  /\ UNCHANGED <<local, remote, network>>

Sweep ==
  /\ selected > 0 /\ selected' = 0
  /\ indexed' = IF selected = 2 /\ Bug = "sweepClear" THEN FALSE ELSE indexed
  /\ UNCHANGED <<local, watermark, highest, latest, network>>

DropExpiry ==
  /\ Bug = "dropExpiry" /\ due /\ payload
  /\ wake' = 0
  /\ UNCHANGED <<facts, seq, acked, due, remote, network, selected>>

Next ==
  \/ SaveDelivery \/ SaveSettled \/ RequestErase \/ Remove \/ Complete
  \/ ToggleIndex \/ Select \/ TimePasses \/ Expire \/ SelectEmpty \/ Sweep \/ DropExpiry
  \/ \E i \in 1..2 : Capture(i) \/ Apply(i) \/ Ack(i) \/ Crash(i)

TypeOK ==
  /\ seq \in 0..MaxSeq /\ acked \in 0..seq /\ wake \in 0..3
  /\ watermark \in 0..seq /\ highest \in 0..seq
  /\ {payload, delivery, request, erased, due, indexed, latest, online} \subseteq BOOLEAN
  /\ selected \in 0..2
  /\ delivery => payload
  /\ \A i \in 1..2 : packet[i][1] \in 0..seq /\ packet[i][2] \in BOOLEAN /\ reply[i] \in 0..seq
NoResurrect == indexed = latest
OwedIsFindable == Owed => indexed \/ (Dirty /\ wake > 0)
CleanAgrees == ~Dirty => (watermark = seq /\ indexed = Owed)
DirtyArmed == Dirty => wake > 0
Retention == payload => wake > 0 /\ wake <= Deadline
====
