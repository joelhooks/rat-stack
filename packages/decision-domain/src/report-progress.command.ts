import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { NotFound } from "./not-found.rejection.ts";
import { ProgressReported } from "./progress-reported.event.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import {
  CardRecord,
  DecisionId,
  Progress,
  SubmissionKey,
  WriteKey,
} from "./values.ts";

export class ReportProgress extends Domain.Command(
  "ReportProgress",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      ...Progress.fields,
      submissionKey: Schema.optional(SubmissionKey),
      idempotencyKey: Schema.optional(WriteKey),
    },
    events: [ProgressReported],
    rejects: [Unauthorized, NotFound, AlreadyClosed, SubmissionConflict],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Report how the work is going after an answer. Work may only start once the undo window has closed. A sequence at or below the last one is ignored.",
  }
) {}
