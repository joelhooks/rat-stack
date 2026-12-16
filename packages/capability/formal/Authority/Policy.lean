namespace Authority

inductive Role where
  | owner | member | collaborator | anonymous
  deriving DecidableEq

inductive Credential where
  | session | localJwt | federatedJwt | oauth
  deriving DecidableEq

inductive Resource where
  | workspace | channel | inbox | policy
  deriving DecidableEq

inductive Action where
  | read | writePost | claim | deliver | inboxRead | wake | mutate | admin
  deriving DecidableEq

inductive Decision where
  | allow | unauthenticated | forbidden | unknown
  deriving DecidableEq

structure Facts where
  role : Role
  via : Credential
  resource : Resource
  action : Action
  surfaces : Option (List String)
  stateStatus : String
  grantRevision : Nat
  currentGrantRevision : Nat
  revocationEpoch : Nat
  currentRevocationEpoch : Nat
  resourceGrant : List Action
  scopes : List String
  ownerBound : Bool
  ownInbox : Bool
  peerGrant : String
  publicRead : Bool
  explicitClaimElevation : Bool
  channelCreation : Bool

def administrative : Action → Bool
  | .mutate | .admin => true
  | _ => false

def roleAllows (f : Facts) : Bool :=
  if administrative f.action || f.channelCreation then f.role == .owner
  else match f.role with
    | .anonymous => false
    | .owner | .member => true
    | .collaborator => match f.action with
      | .read | .writePost | .deliver => true
      | .claim => f.explicitClaimElevation
      | _ => false

def domain : Resource → String
  | .channel => "board"
  | .inbox => "inbox"
  | _ => "space"

def operation : Action → String
  | .read | .inboxRead => "read"
  | .writePost => "write"
  | .claim => "claim"
  | .deliver => "deliver"
  | .wake => "wake"
  | .mutate => "grant-mutate"
  | .admin => "policy-admin"

def credentialAllows (f : Facts) : Bool :=
  match f.via with
  | .session => f.action != .deliver && f.action != .inboxRead
  | .federatedJwt => f.role == .collaborator && f.action != .claim
  | .localJwt => (!administrative f.action || f.ownerBound) &&
      (f.role != .collaborator || f.action != .claim)
  | .oauth =>
    let scope := domain f.resource ++ ":"
    f.scopes.contains (scope ++ operation f.action) ||
      (!administrative f.action && f.scopes.contains (scope ++ "*"))

def resourceAllows (f : Facts) : Bool :=
  f.resourceGrant.contains f.action &&
    match f.resource with
    | .inbox => (f.action == .inboxRead && f.ownInbox) ||
        (f.action == .deliver && f.peerGrant == "active")
    | .policy => administrative f.action
    | .workspace | .channel =>
      match f.action with
      | .read | .writePost | .claim | .mutate => true
      | _ => false

def current (f : Facts) : Bool :=
  f.stateStatus == "known" && f.grantRevision == f.currentGrantRevision &&
    f.revocationEpoch == f.currentRevocationEpoch &&
    !(f.action == .deliver && f.peerGrant == "unknown")

def reachable (f : Facts) (surface : String) : Bool :=
  f.surfaces.all (·.contains surface)

def evaluateAuthority (f : Facts) (surface : String) : Decision :=
  if current f then
    if f.role == .anonymous then
      if reachable f surface && f.publicRead && f.action == .read &&
          f.resource != .inbox && f.resource != .policy then .allow
      else .unauthenticated
    else if reachable f surface && roleAllows f && credentialAllows f && resourceAllows f then .allow
    else .forbidden
  else .unknown

end Authority
