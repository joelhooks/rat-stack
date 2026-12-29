import Lean.Data.Json
import GenAiCost

open Lean GenAiCost

private def bill (p : Prices) (b : Buckets) : Json :=
  Json.mkObj [("fresh", toJson b.fresh), ("read", toJson b.read), ("write", toJson b.write),
    ("output", toJson b.out), ("amount", toJson (toString (cost p b)))]

private def execute (input : String) : Except String Json := do
  let rows ← fromJson? (α := List (List Nat)) (← Json.parse input)
  let results ← rows.mapM fun row => do
    let [i,r,w,o,f,a,b,c] := row | throw "expected four counts and four rates"
    let price : Prices := ⟨f,a,b,c⟩
    return Json.mkObj [("raw", bill price (fromAnthropic i r w o)),
      ("span", toJson ((fromSpan i r w o).map (bill price)))]
  return toJson results

def main : IO UInt32 := do
  match execute (← (← IO.getStdin).readToEnd) with
  | .ok json => IO.println json.compress; return 0
  | .error message => IO.eprintln message; return 1
