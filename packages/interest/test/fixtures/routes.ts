import { Effect } from "effect";

import { interestProjection } from "../../src/routes.js";

const unexpectedPage = () =>
  Effect.die("Operator routes must not render confirmation pages");

export const { interestRoutes } = interestProjection({
  confirmPage: unexpectedPage,
  pageForOutcome: unexpectedPage,
  refusalMessage: () => "Invalid confirmation link",
});
