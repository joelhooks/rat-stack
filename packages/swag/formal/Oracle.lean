import Lean.Data.Json
import Shelf

open Lean Shelf

private def command (slots : Nat) (json : Json) : Except String Cmd := do
  let op ← json.getObjValAs? String "op"
  if op == "setCount" then return .setCount (← json.getObjValAs? Nat "n")
  let id ← json.getObjValAs? Nat "id"
  if id ≥ slots then throw s!"request {id} outside {slots} slots"
  match op with
  | "submit" => return .submit id
  | "approve" => return .approve id
  | "decline" => return .decline id
  | "withdraw" => return .withdraw id
  | "ship" => return .ship id
  | "release" => return .release id
  | _ => throw s!"unknown command {op}"

private def tag : Verdict → String
  | .accepted => "accepted"
  | .countBelowCommitted => "CountBelowCommitted"
  | .outOfStock => "OutOfStock"
  | .requestNotFound => "RequestNotFound"
  | .notApproved => "NotApproved"

private def status : Phase → String
  | .absent => "absent"
  | .pending => "pending"
  | .approved => "approved"
  | .cancelledHeld | .cancelledReleased => "cancelled"
  | .shipped => "shipped"
  | .declined => "declined"
  | .withdrawn => "withdrawn"

private def snapshot (result : Verdict × State) : Json :=
  let (verdict, s) := result
  let requests := s.requests.map fun p =>
    Json.mkObj [("status", toJson (status p)), ("unitHeld", toJson (held p))]
  Json.mkObj [("result", toJson (tag verdict)), ("count", toJson s.count),
    ("approved", toJson s.approved), ("shipped", toJson s.shipped), ("requests", toJson requests)]

private def execute (input : String) : Except String Json := do
  let json ← Json.parse input
  let version ← json.getObjValAs? Nat "version"
  if version != 1 then throw s!"unsupported history version {version}"
  let slots ← json.getObjValAs? Nat "slots"
  let commands ← json.getObjValAs? (List Json) "commands"
  let steps := trace (empty slots) (← commands.mapM (command slots))
  return Json.mkObj [("version", toJson version), ("steps", toJson (steps.map snapshot))]

def main : IO UInt32 := do
  match execute (← (← IO.getStdin).readToEnd) with
  | .ok json => IO.println json.compress; return 0
  | .error message => IO.eprintln message; return 1
