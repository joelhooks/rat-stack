namespace GenAiCost

structure Buckets where
  fresh : Nat
  read : Nat
  write : Nat
  out : Nat
deriving DecidableEq, Repr

structure Prices where
  fresh : Nat
  read : Nat
  write : Nat
  out : Nat

def fromSpan (input read write out : Nat) : Option Buckets :=
  if read + write ≤ input then some ⟨input - read - write, read, write, out⟩ else none

def fromAnthropic (input read write out : Nat) : Buckets := ⟨input, read, write, out⟩

def cost (p : Prices) (b : Buckets) : Nat :=
  b.fresh * p.fresh + b.read * p.read + b.write * p.write + b.out * p.out

def naive (p : Prices) (input read write out : Nat) : Nat :=
  input * p.fresh + read * p.read + write * p.write + out * p.out

theorem partition {i r w o : Nat} {b : Buckets} (h : fromSpan i r w o = some b) :
    b.fresh + b.read + b.write = i ∧
    (∀ (short long : Nat), short + long = w →
      b.fresh + b.read + short + long = i) ∧
    (∀ (limit : Nat) (base higher : Prices),
      cost (if b.fresh + b.read + b.write > limit then higher else base) b =
      if i > limit then cost higher b else cost base b) := by
  unfold fromSpan at h
  split at h
  · cases h
    have sum : i - r - w + r + w = i := by omega
    constructor
    · exact sum
    · constructor
      · intro short long splitSum; simp only; omega
      intro limit base higher
      simp only [sum]
      split <;> rfl
  · cases h

theorem refuses {i r w o : Nat} (h : i < r + w) : fromSpan i r w o = none := by
  unfold fromSpan; rw [ite_eq_right (by omega)]

theorem shapes_agree (i r w o : Nat) :
    fromSpan (i + r + w) r w o = some (fromAnthropic i r w o) := by
  unfold fromSpan fromAnthropic
  rw [ite_eq_left (by omega)]
  congr 2; omega

theorem naive_overcharge {i r w o : Nat} {b : Buckets} (p : Prices)
    (h : fromSpan i r w o = some b) :
    naive p i r w o = cost p b + (r + w) * p.fresh := by
  have hp := (partition h).1
  unfold fromSpan at h
  split at h
  · cases h
    simp only at hp
    unfold naive cost
    simp only
    generalize hf : i - r - w = f at *
    subst hp
    simp only [Nat.add_mul]
    omega
  · cases h

theorem agent_plus_calls_doubles (calls : List Nat) :
    (calls.sum :: calls).sum = 2 * calls.sum := by
  simp only [List.sum_cons]; omega

end GenAiCost
