import Verdict.Lattice

namespace Verdict

theorem unknown_never_allows : allows .unknown = false := rfl

theorem fail_never_allows : allows .fail = false := rfl

theorem combine_unknown_never_passes (v : Value) :
    combine v .unknown ≠ .pass ∧ combine .unknown v ≠ .pass := by
  cases v <;> decide

theorem combine_fail_absorbs (v : Value) :
    combine v .fail = .fail ∧ combine .fail v = .fail := by
  cases v <;> decide

theorem combine_comm (a b : Value) : combine a b = combine b a := by
  cases a <;> cases b <;> rfl

theorem combine_assoc (a b c : Value) :
    combine (combine a b) c = combine a (combine b c) := by
  cases a <;> cases b <;> cases c <;> rfl

theorem combine_idem (a : Value) : combine a a = a := by
  cases a <;> rfl

theorem refine_monotone (e : Value) :
    refine .unknown e = e ∧ refine .fail e = .fail ∧ refine .pass e ≠ .unknown := by
  cases e <;> decide

theorem gate_requires_evidence (verified : Bool) (n : Option Nat) :
    gate verified n = .pass ↔ verified = true ∧ n = some 0 := by
  cases verified <;> cases n with
  | none => decide
  | some n => cases n <;> simp [gate]

theorem retired_left_id (v : GateVerdict) : meetGate .retired v = v := rfl

theorem retired_right_id (v : GateVerdict) : meetGate v .retired = v := by
  cases v <;> rfl

theorem retired_never_allows : allowsGate .retired = false := rfl

theorem all_retired_never_allows (vs : List GateVerdict)
    (h : ∀ v ∈ vs, v = .retired) : allowsGate (combineGates vs) = false := by
  have neutral (xs : List GateVerdict) (all : ∀ v ∈ xs, v = .retired) :
      xs.foldl meetGate .retired = .retired := by
    induction xs with
    | nil => rfl
    | cons x xs ih =>
      rw [List.foldl_cons, all x (by simp), retired_left_id]
      exact ih (fun v hv => all v (List.mem_cons_of_mem _ hv))
  cases vs with
  | nil => rfl
  | cons v vs =>
    rw [combineGates, h v (by simp), neutral vs (fun x hx => h x (List.mem_cons_of_mem _ hx))]
    exact retired_never_allows

theorem retired_cannot_clear_fail :
    meetGate .fail .retired = .fail ∧ meetGate .retired .fail = .fail := by decide

theorem retired_cannot_clear_unknown :
    meetGate .unknown .retired = .unknown ∧ meetGate .retired .unknown = .unknown := by decide

end Verdict
