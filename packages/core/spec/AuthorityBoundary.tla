---- MODULE AuthorityBoundary ----
EXTENDS Naturals

CONSTANTS EnforceRevocationCheck, RefreshNarrows, FailClosedOnUnknown,
          SeparatePolicyEdit, UniformSurfacePdp

Roles == {"internal-member", "external-collaborator", "owner", "unauthenticated"}
Surfaces == {"session", "http", "mcp"}
Delegated == {"federated-jwt", "oauth"}
Local == {"session", "local-jwt"}
Credentials == Delegated \cup Local
Actions == {"write-post", "read", "inbox-deliver", "inbox-read", "grant-mutate", "policy-admin"}
PolicyEdits == {"grant-mutate", "policy-admin"}
Invocations == Actions \ PolicyEdits

VARIABLES role, grantActive, grantRevision, revocationEpoch, lookupStatus,
          reqState, reqSurface, reqVia, reqAction, reqCachedRev, reqCachedEpoch,
          reqCachedRole, reqCachedGrant, handlerExecutions, tokenRole, tokenEpoch

authority == <<role, grantActive, grantRevision, revocationEpoch, lookupStatus>>
request == <<reqSurface, reqVia, reqAction, reqCachedRev, reqCachedEpoch,
             reqCachedRole, reqCachedGrant>>
token == <<tokenRole, tokenEpoch>>

TypeOK ==
  /\ role \in Roles
  /\ grantActive \in BOOLEAN
  /\ grantRevision \in 0..2
  /\ revocationEpoch \in 0..2
  /\ lookupStatus \in {"known", "unknown"}
  /\ reqState \in {"idle", "cached", "checked", "executed", "denied"}
  /\ reqSurface \in Surfaces
  /\ reqVia \in Credentials
  /\ reqAction \in Actions
  /\ reqCachedRev \in 0..2
  /\ reqCachedEpoch \in 0..2
  /\ reqCachedRole \in Roles
  /\ reqCachedGrant \in BOOLEAN
  /\ handlerExecutions \in 0..1
  /\ tokenRole \in Roles
  /\ tokenEpoch \in 0..2

RoleCeiling(r) ==
  CASE r = "owner" -> Actions
    [] r = "internal-member" -> Invocations
    [] r = "external-collaborator" -> {"read", "inbox-deliver"}
    [] OTHER -> {}

CredentialCeiling(v) ==
  IF v = "local-jwt" THEN Actions ELSE Invocations \ {"inbox-read"}

ResourceGrant(active) == IF active THEN Actions ELSE PolicyEdits

Effective(r, v, active) ==
  RoleCeiling(r) \cap CredentialCeiling(v) \cap ResourceGrant(active)

Fresh ==
  /\ reqCachedRev = grantRevision
  /\ reqCachedEpoch = revocationEpoch
  /\ reqCachedRole = role

IsAllowed(r, v, a, active, status) ==
  /\ status = "known" \/ ~FailClosedOnUnknown
  /\ \/ a \in Effective(r, v, active)
     \/ (~SeparatePolicyEdit /\ a \in PolicyEdits /\ "read" \in Effective(r, v, active))

Decision ==
  IF EnforceRevocationCheck
    THEN Fresh /\ IsAllowed(role, reqVia, reqAction, grantActive, lookupStatus)
    ELSE IsAllowed(reqCachedRole, reqVia, reqAction, reqCachedGrant, lookupStatus)

AllowOn(s) == Decision \/ (~UniformSurfacePdp /\ s = "mcp")

InFlight == reqState \in {"cached", "checked"}

Init ==
  /\ role \in Roles
  /\ (grantActive = TRUE \/ grantActive = FALSE)
  /\ grantRevision = 0
  /\ revocationEpoch = 0
  /\ lookupStatus = "known"
  /\ reqState = "idle"
  /\ reqSurface = "session"
  /\ reqVia = "session"
  /\ reqAction = "read"
  /\ reqCachedRev = 0
  /\ reqCachedEpoch = 0
  /\ reqCachedRole = "unauthenticated"
  /\ reqCachedGrant = FALSE
  /\ handlerExecutions = 0
  /\ tokenRole = role
  /\ tokenEpoch = 0

StartRequest ==
  /\ reqState = "idle"
  /\ reqSurface' \in Surfaces
  /\ (reqVia' \in Delegated \/ reqVia' \in Local)
  /\ reqAction' \in Actions
  /\ reqCachedRev' = grantRevision
  /\ reqCachedEpoch' = revocationEpoch
  /\ reqCachedRole' = role
  /\ reqCachedGrant' = grantActive
  /\ reqState' = "cached"
  /\ UNCHANGED <<authority, handlerExecutions, token>>

CheckRequest ==
  /\ reqState = "cached"
  /\ lookupStatus = "known"
  /\ reqState' = "checked"
  /\ UNCHANGED <<authority, request, handlerExecutions, token>>

RevokePeerGrant ==
  /\ InFlight /\ grantActive
  /\ grantActive' = FALSE
  /\ grantRevision' = grantRevision + 1
  /\ UNCHANGED <<role, revocationEpoch, lookupStatus, reqState, request, handlerExecutions, token>>

RemoveWorkspaceMember ==
  /\ InFlight /\ role \in {"internal-member", "external-collaborator"}
  /\ role' = "unauthenticated"
  /\ revocationEpoch' = revocationEpoch + 1
  /\ UNCHANGED <<grantActive, grantRevision, lookupStatus, reqState, request, handlerExecutions, token>>

DowngradeRole ==
  /\ InFlight /\ role = "internal-member"
  /\ role' = "external-collaborator"
  /\ revocationEpoch' = revocationEpoch + 1
  /\ UNCHANGED <<grantActive, grantRevision, lookupStatus, reqState, request, handlerExecutions, token>>

RefreshToken ==
  /\ InFlight /\ lookupStatus = "known"
  /\ role # "unauthenticated" /\ tokenEpoch # revocationEpoch
  /\ tokenRole' = IF RefreshNarrows THEN role ELSE tokenRole
  /\ tokenEpoch' = revocationEpoch
  /\ UNCHANGED <<authority, reqState, request, handlerExecutions>>

LookupUnavailable ==
  /\ InFlight /\ lookupStatus = "known"
  /\ lookupStatus' = "unknown"
  /\ UNCHANGED <<role, grantActive, grantRevision, revocationEpoch,
                 reqState, request, handlerExecutions, token>>

LookupRecovers ==
  /\ InFlight /\ lookupStatus = "unknown"
  /\ lookupStatus' = "known"
  /\ UNCHANGED <<role, grantActive, grantRevision, revocationEpoch,
                 reqState, request, handlerExecutions, token>>

AuthorizeAndExecute ==
  /\ reqState = "checked"
  /\ IF AllowOn(reqSurface)
       THEN /\ reqState' = "executed"
            /\ handlerExecutions' = handlerExecutions + 1
       ELSE /\ reqState' = "denied"
            /\ handlerExecutions' = handlerExecutions
  /\ UNCHANGED <<authority, request, token>>

Next ==
  \/ StartRequest
  \/ CheckRequest
  \/ RevokePeerGrant
  \/ RemoveWorkspaceMember
  \/ DowngradeRole
  \/ RefreshToken
  \/ LookupUnavailable
  \/ LookupRecovers
  \/ AuthorizeAndExecute

DenyZeroExecutions == reqState = "denied" => handlerExecutions = 0

NoInvokePolicyEscalation ==
  handlerExecutions > 0 =>
    /\ reqAction \in PolicyEdits => (role = "owner" /\ reqVia = "local-jwt")
    /\ reqVia = "session" => reqAction # "inbox-read"

NoStaleRevocationExecution ==
  handlerExecutions > 0 =>
    /\ reqCachedRev = grantRevision
    /\ reqCachedEpoch = revocationEpoch

RoleDowngradeNeverWidens ==
  tokenEpoch = revocationEpoch => RoleCeiling(tokenRole) \subseteq RoleCeiling(role)

UnknownFailsClosed == lookupStatus = "unknown" => handlerExecutions = 0

SurfaceEquivalence ==
  reqState \in {"executed", "denied"} =>
    /\ (reqState = "executed") = Decision
    /\ (handlerExecutions = 1) = Decision
    /\ \A s \in Surfaces : AllowOn(s) = (reqState = "executed")
====
