import Authority.Policy

namespace Authority

theorem unknown_lookup_fails_closed (f : Facts) (s : String)
    (h : f.stateStatus ≠ "known" ∨ (f.action = .deliver ∧ f.peerGrant = "unknown")) :
    evaluateAuthority f s = .unknown := by
  rcases h with status | ⟨action, peer⟩
  · simp [evaluateAuthority, current, status]
  · simp [evaluateAuthority, current, action, peer]

theorem revoked_or_missing_denies (f : Facts) (s : String)
    (h : f.stateStatus ≠ "known" ∨ f.grantRevision ≠ f.currentGrantRevision ∨
      f.revocationEpoch ≠ f.currentRevocationEpoch ∨
      (f.action = .deliver ∧ f.peerGrant ≠ "active")) :
    evaluateAuthority f s ≠ .allow := by
  rcases h with status | revision | epoch | ⟨action, peer⟩
  · simp [evaluateAuthority, current, status]
  · simp [evaluateAuthority, current, revision]
  · simp [evaluateAuthority, current, epoch]
  · simp [evaluateAuthority, resourceAllows, action]
    cases f.resource <;> simp [peer, administrative] <;> split <;> (try split) <;> decide

theorem invocation_cannot_mutate_policy (f : Facts) (s : String)
    (edit : administrative f.action = true)
    (invocation : ∀ a ∈ f.resourceGrant, administrative a = false) :
    evaluateAuthority f s ≠ .allow := by
  have absent : f.action ∉ f.resourceGrant := by
    intro granted
    exact Bool.noConfusion (edit.symm.trans (invocation _ granted))
  have notRead : f.action ≠ .read := by
    intro h
    simp [h, administrative] at edit
  simp [evaluateAuthority, resourceAllows, absent, notRead]
  split <;> (try split) <;> decide

theorem surface_equivalence (f : Facts) (a b : String)
    (ha : reachable f a = true) (hb : reachable f b = true) :
    evaluateAuthority f a = evaluateAuthority f b := by
  simp only [evaluateAuthority, ha, hb]

theorem denial_dominates (f : Facts) (s : String)
    (deny : reachable f s = false ∨ (f.role ≠ .anonymous ∧
      (roleAllows f = false ∨ credentialAllows f = false ∨ resourceAllows f = false))) :
    evaluateAuthority f s ≠ .allow := by
  rcases deny with surface | ⟨role, hr | hc | hg⟩ <;>
    simp_all [evaluateAuthority] <;> split <;> (try split) <;> decide

end Authority
