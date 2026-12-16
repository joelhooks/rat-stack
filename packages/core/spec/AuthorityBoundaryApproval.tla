---- MODULE AuthorityBoundaryApproval ----
CONSTANT RecheckAfterApproval

VARIABLES phase, grantActive, role, lookupStatus

authority == <<grantActive, role, lookupStatus>>
Roles == {"internal-member", "external-collaborator"}
Statuses == {"known", "unknown"}

TypeOK ==
  /\ phase \in {"Ready", "ApprovalPending", "ApprovalGranted", "Executed", "Denied"}
  /\ grantActive \in BOOLEAN
  /\ role \in Roles
  /\ lookupStatus \in Statuses

Init ==
  /\ phase = "Ready"
  /\ grantActive \in BOOLEAN
  /\ role \in Roles
  /\ lookupStatus \in Statuses

CanPost ==
  /\ grantActive
  /\ role = "internal-member"
  /\ lookupStatus = "known"

AuthorizeRequest ==
  /\ phase = "Ready"
  /\ phase' = IF CanPost THEN "ApprovalPending" ELSE "Denied"
  /\ UNCHANGED authority

RevokePeerGrant ==
  /\ phase = "ApprovalPending" /\ grantActive
  /\ grantActive' = FALSE
  /\ UNCHANGED <<phase, role, lookupStatus>>

DowngradeRole ==
  /\ phase = "ApprovalPending" /\ role = "internal-member"
  /\ role' = "external-collaborator"
  /\ UNCHANGED <<phase, grantActive, lookupStatus>>

LookupUnavailable ==
  /\ phase = "ApprovalPending" /\ lookupStatus = "known"
  /\ lookupStatus' = "unknown"
  /\ UNCHANGED <<phase, grantActive, role>>

GrantApproval ==
  /\ phase = "ApprovalPending"
  /\ phase' = "ApprovalGranted"
  /\ UNCHANGED authority

AuthorizeAndExecute ==
  /\ phase = "ApprovalGranted"
  /\ phase' = IF RecheckAfterApproval /\ ~CanPost THEN "Denied" ELSE "Executed"
  /\ UNCHANGED authority

Next ==
  \/ AuthorizeRequest
  \/ RevokePeerGrant
  \/ DowngradeRole
  \/ LookupUnavailable
  \/ GrantApproval
  \/ AuthorizeAndExecute

NoExecutionAfterRevocation == phase = "Executed" => grantActive
NoExecutionAfterDowngrade == phase = "Executed" => role = "internal-member"
UnknownFailsClosed == phase = "Executed" => lookupStatus = "known"
====
