import {
  interestProjection,
  withAvailablePageTicket as ticket,
} from "@rat-stack/interest";
import type { InterestOptions } from "@rat-stack/interest";
import { Layer } from "effect";

import {
  confirmPage,
  pageForOutcome,
  refusalMessage,
} from "./interest/pages.js";
import { unavailableSignup } from "./interest/unavailable.js";

export {
  declareInterest,
  joinRequestMiddleware,
  agentSignupLayer,
  interestOperatorOptions,
  intakeApplicationsLayer,
  joinContactStoreLayer,
  interestDirectoryLayer,
  Interest,
  InterestIndex,
} from "@rat-stack/interest";

export type { InterestOptions, JoinContactStub } from "@rat-stack/interest";

const projection = interestProjection({
  confirmPage,
  pageForOutcome,
  refusalMessage,
});

export const { interestCapabilities } = projection;

export const interestRoutes = (options: InterestOptions | undefined) =>
  options === undefined ? Layer.empty : projection.interestRoutes(options);

export const withAvailablePageTicket = (body: string) =>
  ticket(body, unavailableSignup);
