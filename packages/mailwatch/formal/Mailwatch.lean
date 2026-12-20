import Std

namespace Mailwatch

structure Message where
  id : String
  arrival : Nat
  messageDate : Nat
  inbound : Bool
  watchedSender : Bool
  excludedSender : Bool
  noTerms : Bool
  subjectPasses : Bool
  bodyPasses : Bool

def textPasses (message : Message) : Bool :=
  message.noTerms || message.subjectPasses || message.bodyPasses

def eligible (floor : Nat) (message : Message) : Prop :=
  floor < message.arrival ∧ message.inbound = true ∧ message.watchedSender = true ∧
    message.excludedSender = false ∧ textPasses message = true

instance (floor : Nat) (message : Message) : Decidable (eligible floor message) :=
  inferInstanceAs (Decidable (_ ∧ _ ∧ _ ∧ _ ∧ _))

def stage (floor : Nat) (seen : List String) (batch : List Message) : List String × List String :=
  match batch with
  | [] => ([], seen)
  | message :: rest =>
    if eligible floor message ∧ message.id ∉ seen then
      let (fires, next) := stage floor (message.id :: seen) rest
      (message.id :: fires, next)
    else stage floor seen rest

theorem stagePreservesSeen (floor : Nat) (batch : List Message) (seen : List String) (id : String)
    (known : id ∈ seen) : id ∈ (stage floor seen batch).2 := by
  induction batch generalizing seen with
  | nil => simpa [stage]
  | cons message tail ih =>
    simp only [stage]
    split
    · exact ih (message.id :: seen) (List.mem_cons_of_mem _ known)
    · exact ih seen known

theorem seenCannotFire (floor : Nat) (batch : List Message) (seen : List String) (id : String)
    (known : id ∈ seen) : id ∉ (stage floor seen batch).1 := by
  induction batch generalizing seen with
  | nil => simp [stage]
  | cons message tail ih =>
    simp only [stage]
    split
    next fresh =>
      have different : id ≠ message.id := by
        intro eq
        exact fresh.2 (eq ▸ known)
      simpa [List.mem_cons, different] using ih (message.id :: seen) (List.mem_cons_of_mem _ known)
    next _ => exact ih seen known

theorem selectedIds (floor : Nat) (batch : List Message) (seen : List String) (id : String) :
    id ∈ (stage floor seen batch).1 ↔ id ∉ seen ∧ ∃ message ∈ batch, message.id = id ∧ eligible floor message := by
  induction batch generalizing seen with
  | nil => simp [stage]
  | cons head tail ih =>
    by_cases same : id = head.id
    · subst id
      by_cases visited : head.id ∈ seen
      · simp [stage, visited, seenCannotFire floor tail seen head.id visited]
      · by_cases allowed : eligible floor head
        · simp [stage, visited, allowed]
        · simp [stage, visited, allowed, ih seen]
    · by_cases picked : eligible floor head ∧ head.id ∉ seen
      · simp [stage, picked, ih (head.id :: seen), same, Ne.symm same]
      · simp [stage, picked, ih seen, Ne.symm same]

theorem preBaselineDoesNotFire (baseline : Nat) (message : Message) (seen : List String)
    (beforeBaseline : message.arrival ≤ baseline) :
    (stage baseline seen [message]).1 = [] := by
  have tooEarly : ¬ eligible baseline message := fun h => Nat.not_lt_of_ge beforeBaseline h.1
  simp [stage, tooEarly]

theorem oldDateAfterCursorFiresOnce (floor : Nat) (message : Message)
    (rest : List Message) (seen : List String)
    (afterCursor : floor < message.arrival)
    (inbound : message.inbound = true) (watched : message.watchedSender = true)
    (allowed : message.excludedSender = false) (text : textPasses message = true)
    (fresh : message.id ∉ seen) :
    (stage floor seen (message :: rest)).1.head? = some message.id ∧
    message.id ∉ (stage floor seen (message :: rest)).1.tail ∧
    message.id ∉ (stage floor (stage floor seen (message :: rest)).2 (message :: rest)).1 := by
  have selected : eligible floor message ∧ message.id ∉ seen :=
    ⟨⟨afterCursor, inbound, watched, allowed, text⟩, fresh⟩
  have known : message.id ∈ message.id :: seen := by simp
  simp only [stage, ite_eq_left selected, List.head?_cons, List.tail_cons, true_and]
  constructor
  · exact seenCannotFire floor rest (message.id :: seen) message.id known
  · have nextKnown := stagePreservesSeen floor rest (message.id :: seen) message.id known
    have alreadySeen : ¬ (eligible floor message ∧ message.id ∉ (stage floor (message.id :: seen) rest).2) :=
      fun freshAgain => freshAgain.2 nextKnown
    rw [ite_eq_right alreadySeen]
    exact seenCannotFire floor rest _ message.id nextKnown

theorem textMismatchDoesNotFire (floor : Nat) (message : Message) (seen : List String)
    (configured : message.noTerms = false)
    (subject : message.subjectPasses = false) (body : message.bodyPasses = false) :
    (stage floor seen [message]).1 = [] := by
  simp [stage, eligible, textPasses, configured, subject, body]

theorem exclusionWins (floor : Nat) (message : Message) (seen : List String)
    (excluded : message.excludedSender = true) :
    (stage floor seen [message]).1 = [] := by
  simp [stage, eligible, excluded]

def replyByCheck (inboundAt checkedAt replyAt : Nat) : Bool :=
  decide (inboundAt < replyAt ∧ replyAt ≤ checkedAt)

def unanswered (window : Option Nat) (inboundAt syncedAt now : Nat)
    (invite answered : Bool) : Bool :=
  match window with
  | none => false
  | some ms => decide (inboundAt + ms ≤ min syncedAt now) && !invite && !answered

theorem noDeadlineNoUnanswered (inboundAt syncedAt now : Nat) (invite answered : Bool) :
    unanswered none inboundAt syncedAt now invite answered = false := rfl

theorem inviteNoUnanswered (window : Option Nat) (inboundAt syncedAt now : Nat)
    (answered : Bool) : unanswered window inboundAt syncedAt now true answered = false := by
  cases window <;> simp [unanswered]

theorem replyByCheckNoUnanswered (window : Option Nat) (inboundAt syncedAt now replyAt : Nat)
    (later : inboundAt < replyAt) (byCheck : replyAt ≤ now) (invite : Bool) :
    unanswered window inboundAt syncedAt now invite (replyByCheck inboundAt now replyAt) = false := by
  cases window <;> simp [unanswered, replyByCheck, later, byCheck]

def commitWatermark (confirmed : Bool) (cursor staged : Nat) : Nat :=
  if confirmed then max cursor staged else cursor

theorem commitNeverRewinds (confirmed : Bool) (cursor staged : Nat) :
    cursor ≤ commitWatermark confirmed cursor staged := by
  simp only [commitWatermark]
  split
  · exact Nat.le_max_left _ _
  · exact Nat.le_refl _

end Mailwatch
