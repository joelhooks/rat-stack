------------------------- MODULE DeliveryReplay -------------------------
EXTENDS Naturals, FiniteSets, Sequences
CONSTANTS MaxAttempts, Duplicates, Bug

VARIABLES phase, attempts, keys, deadEffects, ledger, effects,
          uncertain, externalEffects, remoteEffect,
          packet, copies, replies, senderUp, recipientUp

sender == <<phase, attempts, keys, deadEffects, uncertain, remoteEffect>>
recipient == <<ledger, effects, externalEffects>>
network == <<packet, copies, replies>>
hosts == <<senderUp, recipientUp>>
SubmissionKey == 1
Waiting == phase = "waiting"
InFlight == packet > 0

Init ==
  /\ phase = "pending" /\ attempts = 0
  /\ keys = <<>>
  /\ deadEffects = {} /\ remoteEffect = "open"
  /\ uncertain = FALSE /\ externalEffects = 0
  /\ ledger = {} /\ effects = 0
  /\ packet = 0 /\ copies = {} /\ replies = {}
  /\ senderUp = TRUE /\ recipientUp = TRUE

Send ==
  /\ senderUp /\ phase = "pending" /\ attempts < MaxAttempts
  /\ attempts' = attempts + 1 /\ phase' = "waiting"
  /\ keys' = Append(keys, IF Bug = "fresh" THEN attempts' ELSE SubmissionKey)
  /\ packet' = attempts'
  /\ UNCHANGED <<deadEffects, uncertain, remoteEffect, recipient, copies, replies, hosts>>

Duplicate ==
  /\ Duplicates /\ ~uncertain /\ InFlight /\ attempts \notin copies
  /\ copies' = copies \cup {attempts}
  /\ UNCHANGED <<sender, recipient, packet, replies, hosts>>

Receive(i) ==
  /\ recipientUp /\ ~uncertain
  /\ effects' = IF keys[i] \in ledger /\ Bug # "missing" THEN effects ELSE effects + 1
  /\ ledger' = ledger \cup {keys[i]}
  /\ replies' = replies \cup {i}
  /\ UNCHANGED <<sender, externalEffects, hosts>>

Apply ==
  /\ InFlight /\ Receive(packet) /\ packet' = 0
  /\ UNCHANGED copies

ApplyCopy(i) ==
  /\ i \in copies /\ i # packet /\ Receive(i) /\ UNCHANGED packet
  /\ copies' = copies \ {i}

Outcome(ambiguous) ==
  IF ledger # {} THEN "applied"
  ELSE IF ambiguous /\ Bug # "coerce" THEN "unknown" ELSE "not-applied"

RetryOrClose(ambiguous) ==
  /\ senderUp /\ Waiting
  /\ phase' = IF attempts < MaxAttempts THEN "pending"
              ELSE IF Bug = "drop" THEN "dropped" ELSE "dead_letter"
  /\ deadEffects' = IF phase' = "dead_letter" THEN {effects} ELSE deadEffects
  /\ uncertain' = ambiguous
  /\ remoteEffect' = IF phase' = "dead_letter" THEN Outcome(ambiguous) ELSE remoteEffect
  /\ UNCHANGED <<attempts, keys, ledger, effects, copies, hosts>>

Unconfirmed ==
  /\ InFlight /\ ledger = {} /\ copies = {}
  /\ RetryOrClose(TRUE) /\ packet' = 0
  /\ externalEffects' \in externalEffects..(externalEffects + 1)
  /\ UNCHANGED replies

DropPacket ==
  /\ InFlight /\ attempts \notin copies
  /\ RetryOrClose(uncertain) /\ packet' = 0 /\ UNCHANGED <<replies, externalEffects>>

LoseAck ==
  /\ attempts \in replies /\ RetryOrClose(uncertain)
  /\ replies' = replies \ {attempts} /\ UNCHANGED <<packet, externalEffects>>

Timeout ==
  /\ attempts \in replies /\ RetryOrClose(uncertain)
  /\ UNCHANGED <<packet, replies, externalEffects>>

Ack(i) ==
  /\ senderUp /\ i \in replies
  /\ phase' = IF (Waiting /\ i = attempts) \/ (phase = "dead_letter" /\ Bug = "late")
              THEN "done" ELSE phase
  /\ replies' = replies \ {i}
  /\ UNCHANGED <<attempts, keys, deadEffects, uncertain, remoteEffect, recipient, packet, copies, hosts>>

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
  /\ UNCHANGED <<sender, effects, externalEffects, network, senderUp>>

Next ==
  \/ Send \/ Apply \/ LoseAck \/ Timeout \/ DropPacket \/ Unconfirmed \/ Duplicate
  \/ CrashSender \/ RecoverSender \/ CrashRecipient \/ RecoverRecipient
  \/ \E i \in 1..attempts : ApplyCopy(i) \/ Ack(i)

TypeOK ==
  /\ attempts \in 0..MaxAttempts /\ {senderUp, recipientUp} \subseteq BOOLEAN
  /\ Len(keys) = attempts /\ packet \in 0..attempts
  /\ InFlight => (Waiting /\ packet = attempts)
  /\ copies \subseteq 1..attempts /\ replies \subseteq 1..attempts
  /\ ledger \subseteq 1..MaxAttempts /\ effects = Cardinality(ledger)
  /\ phase = "done" => SubmissionKey \in ledger

  /\ externalEffects \in 0..attempts
  /\ uncertain => ledger = {} /\ effects = 0
  /\ phase # "dead_letter" => remoteEffect = "open"
  /\ phase = "dead_letter" /\ ~uncertain =>
       remoteEffect = (IF ledger = {} THEN "not-applied" ELSE "applied")

UnknownRemoteEffectPreserved ==
  phase = "dead_letter" /\ uncertain => remoteEffect = "unknown"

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
