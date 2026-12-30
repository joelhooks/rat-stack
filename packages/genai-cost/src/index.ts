import { defineContract } from "@rat-stack/capability/contract";
import { implement } from "@rat-stack/capability/implement";
import { Effect } from "effect";

import { quote } from "./quote.js";
import { CostRefused, Quote, Request } from "./schemas.js";
import { TraceRequest, TraceQuote, TraceRefused, quoteTrace } from "./trace.js";

export { quote } from "./quote.js";

export { TraceRequest, TraceQuote, TraceRefused, quoteTrace } from "./trace.js";

export { CostRefused, Quote, Request } from "./schemas.js";

export const genAiCostContract = defineContract("gen_ai_cost", {
  annotations: { idempotent: true, readOnly: true },
  description:
    "Price one text inference in trillionths of the supplied currency using dated per-token rates.",
  input: Request,
  output: Quote,
  failure: CostRefused,
  http: { method: "POST", path: "/gen-ai/cost" },
});

export const genAiCost = implement(genAiCostContract, (input) =>
  Effect.fromResult(quote(input))
);

export const genAiTraceCostContract = defineContract("gen_ai_trace_cost", {
  annotations: { idempotent: true, readOnly: true },
  description:
    "Reconcile a complete GenAI trace and price each text completion once.",
  input: TraceRequest,
  output: TraceQuote,
  failure: TraceRefused,
  http: { method: "POST", path: "/gen-ai/trace-cost" },
});

export const genAiTraceCost = implement(genAiTraceCostContract, (input) =>
  Effect.fromResult(quoteTrace(input))
);
