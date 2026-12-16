------------------------- MODULE DeliveryReplay -------------------------
EXTENDS Naturals, FiniteSets, Sequences
CONSTANTS MaxAttempts, Duplicates, Bug

VARIABLES phase, attempts, keys, deadEffects, ledger, effects,
          packet, copies, replies, senderUp, recipientUp

sender == <<phase, attempts, keys, deadEffects>>
recipient == <<ledger, effects>>
network == <<packet, copies, replies>>
hosts == <<senderUp, recipientUp>>
SubmissionKey == 1
Waiting == phase = "waiting"
InFlight == packet > 0

Init ==
  /\ phase = "pending" /\ attempts = 0
  /\ keys = <<>>
  /\ deadEffects = {}
  /\ ledger = {} /\ effects = 0
  /\ packet = 0 /\ copies = {} /\ replies = {}
  /\ senderUp = TRUE /\ recipientUp = TRUE

Send ==
  /\ senderUp /\ phase = "pending" /\ attempts < MaxAttempts
  /\ attempts' = attempts + 1 /\ phase' = "waiting"
  /\ keys' = Append(keys, IF Bug = "fresh" THEN attempts' ELSE SubmissionKey)
  /\ packet' = attempts'
  /\ UNCHANGED <<deadEffects, recipient, copies, replies, hosts>>

Duplicate ==
  /\ Duplicates /\ InFlight /\ attempts \notin copies
  /\ copies' = copies \cup {attempts}
  /\ UNCHANGED <<sender, recipient, packet, replies, hosts>>

Receive(i) ==
  /\ recipientUp
  /\ effects' = IF keys[i] \in ledger /\ Bug # "missing" THEN effects ELSE effects + 1
  /\ ledger' = ledger \cup {keys[i]}
  /\ replies' = replies \cup {i}
  /\ UNCHANGED <<sender, hosts>>

Apply ==
  /\ InFlight /\ Receive(packet) /\ packet' = 0
  /\ UNCHANGED copies

ApplyCopy(i) ==
  /\ i \in copies /\ i # packet /\ Receive(i) /\ UNCHANGED packet
  /\ copies' = copies \ {i}

RetryOrClose ==
  /\ senderUp /\ Waiting
  /\ phase' = IF attempts < MaxAttempts THEN "pending"
              ELSE IF Bug = "drop" THEN "dropped" ELSE "dead_letter"
  /\ deadEffects' = IF phase' = "dead_letter" THEN {effects} ELSE deadEffects
  /\ UNCHANGED <<attempts, keys, recipient, copies, hosts>>

DropPacket ==
  /\ InFlight /\ attempts \notin copies
  /\ RetryOrClose /\ packet' = 0 /\ UNCHANGED replies

LoseAck ==
  /\ attempts \in replies /\ RetryOrClose
  /\ replies' = replies \ {attempts} /\ UNCHANGED packet

Timeout ==
  /\ attempts \in replies /\ RetryOrClose
  /\ UNCHANGED <<packet, replies>>

Ack(i) ==
  /\ senderUp /\ i \in replies
  /\ phase' = IF (Waiting /\ i = attempts) \/ (phase = "dead_letter" /\ Bug = "late")
              THEN "done" ELSE phase
  /\ replies' = replies \ {i}
  /\ UNCHANGED <<attempts, keys, deadEffects, recipient, packet, copies, hosts>>

CrashSender ==
  /\ senderUp /\ senderUp' = FALSE
  /\ UNCHANGED <<sender, recipient, network, recipientUp>>

RecoverSender ==
  /\ ~senderUp /\ senderUp' = TRUE
  /\ UNCHANGED <<sender, recipient, network, recipientUp>>

CrashRecipient ==
  /\ recipientUp /\ recipientUp' = FALSE
  /\ UNCHANGED <<sender, recipient, network, senderUp>>

RecoverRecipient ==
  /\ ~recipientUp /\ recipientUp' = TRUE
  /\ ledger' = IF Bug = "forget" THEN {} ELSE ledger
  /\ UNCHANGED <<sender, effects, network, senderUp>>

Next ==
  \/ Send \/ Apply \/ LoseAck \/ Timeout \/ DropPacket \/ Duplicate
  \/ CrashSender \/ RecoverSender \/ CrashRecipient \/ RecoverRecipient
  \/ \E i \in 1..attempts : ApplyCopy(i) \/ Ack(i)

TypeOK ==
  /\ attempts \in 0..MaxAttempts /\ {senderUp, recipientUp} \subseteq BOOLEAN
  /\ Len(keys) = attempts /\ packet \in 0..attempts
  /\ InFlight => (Waiting /\ packet = attempts)
  /\ copies \subseteq 1..attempts /\ replies \subseteq 1..attempts
  /\ ledger \subseteq 1..MaxAttempts /\ effects = Cardinality(ledger)
  /\ phase = "done" => SubmissionKey \in ledger

AtMostOneEffect == effects <= 1
StableKeyAcrossRetries == \A i \in 1..attempts : keys[i] = SubmissionKey
NoSilentDrop ==
  \/ phase = "done" /\ effects > 0
  \/ phase = "pending" /\ attempts < MaxAttempts
  \/ Waiting /\ attempts > 0 /\ (packet = attempts \/ attempts \in replies)
  \/ phase = "dead_letter" /\ attempts = MaxAttempts /\ deadEffects # {}
DeadLetterIsTerminal ==
  deadEffects # {} => phase = "dead_letter" /\ deadEffects = {effects} /\ effects = Cardinality(ledger)
====
