namespace Shelf

inductive Phase where
  | absent | pending | approved | cancelledHeld | cancelledReleased | shipped | declined | withdrawn
  deriving DecidableEq, Repr

inductive Cmd where
  | setCount (n : Nat)
  | submit (id : Nat)
  | approve (id : Nat)
  | decline (id : Nat)
  | withdraw (id : Nat)
  | ship (id : Nat)
  | release (id : Nat)

inductive Verdict where
  | accepted | countBelowCommitted | outOfStock | requestNotFound | notApproved
  deriving DecidableEq

structure State where
  count : Nat
  approved : Int
  shipped : Int
  requests : List Phase

def held : Phase → Bool
  | .approved | .cancelledHeld => true
  | _ => false

def sent : Phase → Bool
  | .shipped => true
  | _ => false

def heldCount (s : State) := s.requests.countP held
def sentCount (s : State) := s.requests.countP sent
def pendingCount (s : State) := s.requests.countP (· == .pending)
def committed (s : State) := s.approved + s.shipped
def available (s : State) := (s.count : Int) - committed s

def Inv (s : State) : Prop :=
  0 ≤ s.approved ∧ 0 ≤ s.shipped ∧ committed s ≤ (s.count : Int) ∧
  s.approved = (heldCount s : Int) ∧ s.shipped = (sentCount s : Int)

def empty (slots : Nat) : State := ⟨0, 0, 0, List.replicate slots .absent⟩

def changeRequest (s : State) (id : Nat) (phase : Phase) (reserved dispatched : Int) : State :=
  { s with requests := s.requests.set id phase,
           approved := s.approved + reserved, shipped := s.shipped + dispatched }

def step (s : State) : Cmd → Verdict × State
  | .setCount n =>
    if (n : Int) < committed s then (.countBelowCommitted, s)
    else (.accepted, { s with count := n })
  | .submit id =>
    match s.requests[id]? with
    | none => (.requestNotFound, s)
    | some .absent =>
      if available s ≤ 0 ∨ (pendingCount s : Int) ≥ 3 * available s then (.outOfStock, s)
      else (.accepted, changeRequest s id .pending 0 0)
    | some _ => (.accepted, s)
  | .approve id =>
    match s.requests[id]? with
    | some .approved => (.accepted, s)
    | some .pending =>
      if available s ≤ 0 then (.outOfStock, s)
      else (.accepted, changeRequest s id .approved 1 0)
    | _ => (.requestNotFound, s)
  | .decline id =>
    match s.requests[id]? with
    | some .pending => (.accepted, changeRequest s id .declined 0 0)
    | some .approved => (.accepted, changeRequest s id .declined (-1) 0)
    | _ => (.requestNotFound, s)
  | .withdraw id =>
    match s.requests[id]? with
    | none | some .absent => (.requestNotFound, s)
    | some .pending => (.accepted, changeRequest s id .withdrawn 0 0)
    | some .approved => (.accepted, changeRequest s id .cancelledHeld 0 0)
    | some _ => (.accepted, s)
  | .ship id =>
    match s.requests[id]? with
    | some .approved | some .cancelledHeld => (.accepted, changeRequest s id .shipped (-1) 1)
    | some .pending => (.notApproved, s)
    | _ => (.requestNotFound, s)
  | .release id =>
    match s.requests[id]? with
    | some .cancelledHeld => (.accepted, changeRequest s id .cancelledReleased (-1) 0)
    | _ => (.requestNotFound, s)

def run (s : State) : List Cmd → State
  | [] => s
  | c :: cs => run (step s c).2 cs

def trace (s : State) : List Cmd → List (Verdict × State)
  | [] => []
  | c :: cs =>
    let result := step s c
    result :: trace result.2 cs

end Shelf
