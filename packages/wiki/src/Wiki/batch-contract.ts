import {
  PageOrRevisionNotFound,
  RevisionConflict,
  WikiValidationRejected,
} from "./Rejections.rejection.ts";
import { Revision, WikiChanges } from "./WikiValues.ts";

export const rejects = [
  PageOrRevisionNotFound,
  RevisionConflict,
  WikiValidationRejected,
] as const;

export const batch = { expectedHeadRevision: Revision, changes: WikiChanges };
