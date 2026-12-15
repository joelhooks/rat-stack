import Shelf.Inventory

namespace Shelf

theorem empty_inv (slots : Nat) : Inv (empty slots) := by
  simp [Inv, empty, committed, heldCount, sentCount, List.countP_replicate, held, sent]

private theorem recount (p : Phase → Bool) (xs : List Phase) (id : Nat) (old new : Phase)
    (found : xs[id]? = some old) :
    ((xs.set id new).countP p : Int) =
      (xs.countP p : Int) - (if p old then 1 else 0) + (if p new then 1 else 0) := by
  induction xs generalizing id with
  | nil => simp at found
  | cons x xs ih =>
    cases id with
    | zero =>
      simp at found
      subst x
      simp only [List.set, List.countP_cons]
      cases ho : p old <;> cases hn : p new <;> simp <;> omega
    | succ id =>
      simp only [List.getElem?_cons_succ] at found
      specialize ih id found
      simp only [List.set, List.countP_cons]
      omega

private theorem change_preserves {s : State} {id : Nat} {old new : Phase} {a b : Int}
    (inv : Inv s) (found : s.requests[id]? = some old)
    (ha : a = (if held new then 1 else 0) - (if held old then 1 else 0))
    (hb : b = (if sent new then 1 else 0) - (if sent old then 1 else 0))
    (room : committed s + a + b ≤ (s.count : Int)) :
    Inv (changeRequest s id new a b) := by
  have rh := recount held _ _ _ new found
  have rs := recount sent _ _ _ new found
  simp only [Inv, changeRequest, committed, heldCount, sentCount] at *
  omega

theorem step_preserves (s : State) (c : Cmd) (inv : Inv s) : Inv (step s c).2 := by
  cases c <;> simp only [step] <;> split <;> try split
  all_goals first
    | exact inv
    | apply change_preserves inv
      · assumption
      · rfl
      · rfl
      simp only [Inv, available] at *
      omega
    | simp only [Inv, committed, heldCount, sentCount] at *
      omega

private theorem run_inv (s : State) (cs : List Cmd) (inv : Inv s) : Inv (run s cs) := by
  induction cs generalizing s with
  | nil => exact inv
  | cons c cs ih => exact ih _ (step_preserves s c inv)

theorem history_conserves (slots : Nat) (cs : List Cmd) : Inv (run (empty slots) cs) :=
  run_inv _ cs (empty_inv slots)

theorem trace_conserves (s : State) (cs : List Cmd) (inv : Inv s) :
    ∀ result ∈ trace s cs, Inv result.2 := by
  induction cs generalizing s with
  | nil => simp [trace]
  | cons c cs ih =>
    have next := step_preserves s c inv
    simp only [trace, List.forall_mem_cons]
    exact ⟨next, ih _ next⟩

theorem cancel_keeps_reservation (s : State) (id : Nat)
    (found : s.requests[id]? = some .approved) :
    let result := step s (.withdraw id)
    result.1 = .accepted ∧ result.2.requests[id]? = some .cancelledHeld ∧
    result.2.approved = s.approved ∧ result.2.shipped = s.shipped := by
  obtain ⟨h, _⟩ := List.getElem?_eq_some_iff.mp found
  simp [step, found, changeRequest, List.getElem?_set_self h]

theorem ship_conserves_committed (s : State) (id : Nat)
    (found : s.requests[id]? = some .approved ∨ s.requests[id]? = some .cancelledHeld) :
    let result := step s (.ship id)
    result.1 = .accepted ∧ result.2.requests[id]? = some .shipped ∧
    result.2.approved = s.approved - 1 ∧ result.2.shipped = s.shipped + 1 ∧
    committed result.2 = committed s := by
  rcases found with h | h <;>
    obtain ⟨bound, _⟩ := List.getElem?_eq_some_iff.mp h <;>
    simp [step, h, changeRequest, List.getElem?_set_self bound, committed] <;> omega

end Shelf
