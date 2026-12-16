namespace Verdict

inductive Value where
  | unknown | pass | fail
  deriving DecidableEq

def allows : Value → Bool
  | .pass => true
  | _ => false

def combine : Value → Value → Value
  | .fail, _ | _, .fail => .fail
  | .pass, .pass => .pass
  | _, _ => .unknown

def conjunction : List Value → Value
  | [] => .unknown
  | v :: vs => vs.foldl combine v

def refine : Value → Value → Value
  | .unknown, v => v
  | .pass, .fail => .fail
  | v, _ => v

def gate (verified : Bool) (count : Option Nat) : Value :=
  match verified, count with
  | true, some 0 => .pass
  | true, some _ => .fail
  | _, _ => .unknown

inductive GateVerdict where
  | pass | unknown | fail | retired
  deriving DecidableEq

def meetGate : GateVerdict → GateVerdict → GateVerdict
  | .retired, v | v, .retired => v
  | .fail, _ | _, .fail => .fail
  | .pass, .pass => .pass
  | _, _ => .unknown

def combineGates : List GateVerdict → GateVerdict
  | [] => .unknown
  | v :: vs => vs.foldl meetGate v

def allowsGate : GateVerdict → Bool
  | .pass => true
  | _ => false

end Verdict
