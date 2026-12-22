import { PAGE_TICKET_PLACEHOLDER } from "@rat-stack/core/intake";

export const SIGNUP_UNAVAILABLE =
  "Signup is temporarily unavailable; try again shortly.";

export const unavailableSignup = (body: string) =>
  body
    .replace(
      /The page ticket is:[\s\S]*?Do not claim they joined or received a seat from the submission response\./u,
      SIGNUP_UNAVAILABLE
    )
    .replaceAll(PAGE_TICKET_PLACEHOLDER, SIGNUP_UNAVAILABLE);
