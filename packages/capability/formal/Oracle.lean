import Lean.Data.Json
import Authority.Policy
import Verdict.Lattice

open Lean Authority Verdict

private def role : String → Except String Role
  | "owner" => .ok .owner
  | "internal-member" => .ok .member
  | "external-collaborator" => .ok .collaborator
  | "unauthenticated" => .ok .anonymous
  | x => .error s!"unsupported role {x}"

private def credential : String → Except String Credential
  | "session" => .ok .session
  | "local-jwt" => .ok .localJwt
  | "federated-jwt" => .ok .federatedJwt
  | "oauth" => .ok .oauth
  | x => .error s!"unsupported credential {x}"

private def resource : String → Except String Resource
  | "personal-workspace" | "member-workspace" | "managed-workspace" => .ok .workspace
  | "channel" => .ok .channel
  | "inbox" => .ok .inbox
  | "org-policy" => .ok .policy
  | x => .error s!"unsupported resource {x}"

private def action : String → Except String Action
  | "read" => .ok .read
  | "write-post" => .ok .writePost
  | "claim" => .ok .claim
  | "inbox-deliver" => .ok .deliver
  | "inbox-read" => .ok .inboxRead
  | "inbox-wake" => .ok .wake
  | "grant-mutate" => .ok .mutate
  | "policy-admin" => .ok .admin
  | x => .error s!"unsupported action {x}"

private def authority (j : Json) : Except String String := do
  let flag := fun k => (j.getObjValAs? (Option Bool) k).map (·.getD false)
  let grants ← j.getObjValAs? (List String) "resourceGrant"
  let facts : Facts := {
    role := ← role (← j.getObjValAs? String "role")
    via := ← credential (← j.getObjValAs? String "via")
    resource := ← resource (← j.getObjValAs? String "resource")
    action := ← action (← j.getObjValAs? String "action")
    surfaces := ← j.getObjValAs? (Option (List String)) "surfaces"
    stateStatus := ← j.getObjValAs? String "stateStatus"
    grantRevision := ← j.getObjValAs? Nat "grantRevision"
    currentGrantRevision := ← j.getObjValAs? Nat "currentGrantRevision"
    revocationEpoch := ← j.getObjValAs? Nat "revocationEpoch"
    currentRevocationEpoch := ← j.getObjValAs? Nat "currentRevocationEpoch"
    resourceGrant := ← grants.mapM action
    scopes := (← j.getObjValAs? (Option (List String)) "scopes").getD []
    ownerBound := ← flag "ownerBound"
    ownInbox := ← flag "ownInbox"
    peerGrant := (← j.getObjValAs? (Option String) "peerGrant").getD "absent"
    publicRead := ← flag "publicRead"
    explicitClaimElevation := ← flag "explicitClaimElevation"
    channelCreation := ← flag "channelCreation"
  }
  return match evaluateAuthority facts (← j.getObjValAs? String "surface") with
    | .allow => "allow"
    | .unauthenticated => "deny:unauthenticated"
    | .forbidden => "deny:forbidden"
    | .unknown => "deny:unknown-fail-closed"

private def value : String → Except String Value
  | "pass" => .ok .pass
  | "fail" => .ok .fail
  | "unknown" => .ok .unknown
  | x => .error s!"unsupported verdict {x}"

private def tag : Value → Json
  | .pass => .str "pass"
  | .fail => .str "fail"
  | .unknown => .str "unknown"

private def verdict (j : Json) : Except String Json := do
  let op ← j.getObjValAs? String "op"
  let values ← ((← j.getObjValAs? (Option (List String)) "values").getD []).mapM value
  match op, values with
  | "combine", vs => return tag (conjunction vs)
  | "refine", [a, b] => return tag (refine a b)
  | "allows", [a] => return toJson (allows a)
  | "decode", [] | "copy", [] | "forged", [] =>
    let raw := j.getObjValD "raw"
    let count := raw.getNat?.toOption.filter (· ≤ 9007199254740991)
    return tag (gate (op == "decode") count)
  | _, _ => throw s!"invalid verdict operation {op}"

private def execute (input : String) : Except String Json := do
  let json ← Json.parse input
  let version ← json.getObjValAs? Nat "version"
  if version != 1 then throw s!"unsupported version {version}"
  let facts ← json.getObjValAs? (Array Json) "authority"
  let cases ← json.getObjValAs? (Array Json) "verdict"
  return Json.mkObj [("version", toJson version),
    ("authority", toJson (← facts.mapM authority)), ("verdict", toJson (← cases.mapM verdict))]

def main : IO UInt32 := do
  match execute (← (← IO.getStdin).readToEnd) with
  | .ok json => IO.println json.compress; return 0
  | .error message => IO.eprintln message; return 1
