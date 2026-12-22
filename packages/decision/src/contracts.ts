import type { AuthorizationSpec } from "@rat-stack/capability/authorize";
import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

import {
  DecisionStoreUnavailable,
  SubmitFailure,
  UndoFailure,
} from "./failures/index.js";
import {
  Decision,
  DecisionId,
  DecisionIntent,
  DecisionRecord,
  Revision,
  SubmitReceipt,
  UndoReceipt,
} from "./schema.js";

const personSurfaces = ["session", "http", "rpc"] as const;

export const decisionReadAuthorization = {
  action: "decision.read",
  policyClass: "invoke",
  surfaces: [...personSurfaces, "mcp", "cli", "code-mode"],
} as const satisfies AuthorizationSpec;

export const decisionSubmitAuthorization = {
  action: "decision.submit",
  policyClass: "invoke",
  surfaces: personSurfaces,
} as const satisfies AuthorizationSpec;

export const decisionUndoAuthorization = {
  action: "decision.undo",
  policyClass: "invoke",
  surfaces: personSurfaces,
} as const satisfies AuthorizationSpec;

export const decisionReadContract = defineContract("decision_read", {
  annotations: { idempotent: true, readOnly: true },
  authorization: decisionReadAuthorization,
  description:
    "Read the owner's current record for one decision. A null record means the owner holds nothing under that id.",
  failure: DecisionStoreUnavailable,
  http: { method: "GET", path: "/decisions/:decisionId" },
  input: Schema.Struct({ decisionId: DecisionId }),
  output: Schema.Struct({ record: Schema.NullOr(DecisionRecord) }),
});

export const decisionSubmitContract = defineContract("decision_submit", {
  annotations: { idempotent: true },
  authorization: decisionSubmitAuthorization,
  description:
    "Record a person's answer or deferral for one decision revision. The first answer wins; repeating it returns the same receipt.",
  failure: SubmitFailure,
  http: { method: "POST", path: "/decisions/:decisionId/submit" },
  input: Schema.Struct({
    contentDigest: Decision.fields.contentDigest,
    decisionId: DecisionId,
    intent: Schema.Union([
      DecisionIntent.cases.Answer,
      DecisionIntent.cases.Defer,
    ]),
    revision: Revision,
  }),
  output: SubmitReceipt,
});

export const decisionUndoContract = defineContract("decision_undo", {
  annotations: { idempotent: true },
  authorization: decisionUndoAuthorization,
  description:
    "Take back a person's answer while the owner still allows it. The question reopens at a higher revision.",
  failure: UndoFailure,
  http: { method: "POST", path: "/decisions/:decisionId/undo" },
  input: Schema.Struct({ decisionId: DecisionId, revision: Revision }),
  output: UndoReceipt,
});
