import * as Mac from "effect/crypto/Mac";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

const encoder = new TextEncoder();

export const bearerMatches = (
  token: Option.Option<Redacted.Redacted>,
  authorization: string | undefined
) => {
  if (Option.isNone(token) || authorization === undefined) {
    return false;
  }

  const expected = Redacted.value(token.value);

  return (
    expected.length > 0 &&
    Mac.timingSafeEqual(
      encoder.encode(authorization),
      encoder.encode(`Bearer ${expected}`)
    )
  );
};
