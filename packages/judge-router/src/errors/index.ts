import type { JudgeBudgetExceeded } from "./judge-budget-exceeded.js";
import type { JudgeDecodeError } from "./judge-decode-error.js";
import type { JudgeModelMismatch } from "./judge-model-mismatch.js";
import type { JudgeRateLimited } from "./judge-rate-limited.js";
import type { JudgeStateRejected } from "./judge-state-rejected.js";
import type { JudgeUnavailable } from "./judge-unavailable.js";

export { AdmissionStorageError } from "./admission-storage-error.js";

export { JudgeBudgetExceeded } from "./judge-budget-exceeded.js";

export { JudgeDecodeError } from "./judge-decode-error.js";

export { JudgeModelMismatch } from "./judge-model-mismatch.js";

export { JudgeRateLimited } from "./judge-rate-limited.js";

export { JudgeStateRejected } from "./judge-state-rejected.js";

export { JudgeUnavailable } from "./judge-unavailable.js";

export { PinnedModelRejected } from "./pinned-model-rejected.js";

export type JudgeError =
  | JudgeBudgetExceeded
  | JudgeDecodeError
  | JudgeModelMismatch
  | JudgeRateLimited
  | JudgeStateRejected
  | JudgeUnavailable;
