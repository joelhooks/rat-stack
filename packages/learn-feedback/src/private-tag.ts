import * as Cloudflare from "@alchemy.run/cloudflare";
import { privateObservability } from "@rat-stack/core/observability-off";
import type { RuntimeContext } from "alchemy";
import type { HttpEffect } from "alchemy/Http";

import { feedbackAuthBuild } from "./build-options.js";

export const feedbackAuthDeployment = {
  build: feedbackAuthBuild,
  observability: privateObservability,
  workersDev: false,
};

export class LearnFeedbackAuth extends Cloudflare.Worker<
  LearnFeedbackAuth,
  { readonly fetch: HttpEffect<RuntimeContext> }
>()("LearnFeedbackAuth") {}
