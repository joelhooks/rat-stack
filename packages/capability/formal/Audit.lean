import Authority.Proofs
import Verdict.Proofs

#print axioms Authority.unknown_lookup_fails_closed
#print axioms Authority.revoked_or_missing_denies
#print axioms Authority.invocation_cannot_mutate_policy
#print axioms Authority.surface_equivalence
#print axioms Authority.denial_dominates
#print axioms Verdict.unknown_never_allows
#print axioms Verdict.fail_never_allows
#print axioms Verdict.combine_unknown_never_passes
#print axioms Verdict.combine_fail_absorbs
#print axioms Verdict.combine_comm
#print axioms Verdict.combine_assoc
#print axioms Verdict.combine_idem
#print axioms Verdict.refine_monotone
#print axioms Verdict.gate_requires_evidence
#print axioms Verdict.retired_left_id
#print axioms Verdict.retired_right_id
#print axioms Verdict.retired_never_allows
#print axioms Verdict.all_retired_never_allows
#print axioms Verdict.retired_cannot_clear_fail
#print axioms Verdict.retired_cannot_clear_unknown
