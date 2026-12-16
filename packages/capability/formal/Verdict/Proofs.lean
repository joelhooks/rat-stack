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

end Verdict
