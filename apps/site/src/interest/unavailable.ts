export const SIGNUP_UNAVAILABLE =
  "Signup is temporarily unavailable; try again shortly.";

export const unavailableSignup = (body: string) =>
  body
    .replace(
      /The page ticket is:[\s\S]*?Do not claim they joined or received a seat from the submission response\./u,
      SIGNUP_UNAVAILABLE
    )
    .replaceAll("__INTAKE_PAGE_TICKET__", SIGNUP_UNAVAILABLE);
