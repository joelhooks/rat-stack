import { Schema } from "effect";

import { DecisionConflict } from "./decision-conflict.js";
import { DecisionDeliveryFailed } from "./decision-delivery-failed.js";
import { DecisionRefused } from "./decision-refused.js";
import { UndoTooLate } from "./undo-too-late.js";

export { DecisionConflict } from "./decision-conflict.js";

export { DecisionDeliveryFailed } from "./decision-delivery-failed.js";

export { DecisionRefused } from "./decision-refused.js";

export { DecisionStoreUnavailable } from "./decision-store-unavailable.js";

export { UndoTooLate } from "./undo-too-late.js";

export const SubmitFailure = Schema.Union([
  DecisionConflict,
  DecisionRefused,
  DecisionDeliveryFailed,
]);

export const UndoFailure = Schema.Union([
  DecisionConflict,
  DecisionRefused,
  DecisionDeliveryFailed,
  UndoTooLate,
]);
