# Provenance

`@rat-stack/judge-router` generalizes bounded-decision routing patterns first proven in Joel's Front-Desk router, rewritten from scratch for Rat Stack's Effect 4.2, Spock 0.18.0, and L1–L7 cartridge laws:

- Effect `Judge` service shape (`noul`, `choice`, and `score` questions with structured `JudgeResult` metadata)
- Canonical-reverse choice option averaging (`canonical-reverse-mean-v1`) with stable ID tie-breaking and dual raw-call audit retention
- Claim-before-spend atomic admission identity `(sourceRevision, contextRevision, questionSetVersion, model)` with per-pass cap, deferred overflow counting, and zero automatic retries on `pending` or HTTP `429`
- Rules-first baseline measurement, strict redacted `JudgeState` fence, pinned `jev-1.13.0` model verification, separated `synthetic` / `explicit` / `inferred` eval cohorts, exact Clopper–Pearson intervals, and planted-bug mutation verification
