import { DecisionActor } from "@rat-stack/decision-domain/decision-actor.context";
import { DecisionId, Reference } from "@rat-stack/decision-domain/values";
import { DateTime, Effect, Option, Redacted, Schema } from "effect";
import { jwtVerify, SignJWT } from "jose";

const audience = "decision-side-chat";

const longestLife = "24h";

const encoder = new TextEncoder();

const SideChatClaims = Schema.Struct({
  decisionId: DecisionId,
  threadId: Reference,
});

const decodeClaims = Schema.decodeUnknownOption(SideChatClaims);

const keyOf = (secret: Redacted.Redacted) =>
  encoder.encode(Redacted.value(secret));

export const mintSideChatToken = Effect.fn("SideChatToken.mint")(
  function* mintSideChatToken(
    secret: Redacted.Redacted,
    claims: typeof SideChatClaims.Type,
    lifeMs: number
  ) {
    const now = yield* DateTime.now;

    const token = yield* Effect.promise(() =>
      new SignJWT({ ...claims })
        .setProtectedHeader({ alg: "HS256" })
        .setAudience(audience)
        .setIssuedAt(DateTime.toDateUtc(now))
        .setExpirationTime(
          DateTime.toDateUtc(DateTime.add(now, { milliseconds: lifeMs }))
        )
        .sign(keyOf(secret))
    );

    return Redacted.make(token);
  }
);

export const verifySideChatToken = Effect.fn("SideChatToken.verify")(
  function* verifySideChatToken(secret: Redacted.Redacted, token: string) {
    const now = yield* DateTime.now;

    const verified = yield* Effect.tryPromise({
      try: () =>
        jwtVerify(token, keyOf(secret), {
          algorithms: ["HS256"],
          audience,
          currentDate: DateTime.toDateUtc(now),
          maxTokenAge: longestLife,
          requiredClaims: ["exp", "iat"],
        }),
      catch: () => "refused" as const,
    }).pipe(Effect.option);

    return verified.pipe(
      Option.flatMap(({ payload }) => decodeClaims(payload)),
      Option.map((claims) => DecisionActor.cases.SideChatAgent.make(claims))
    );
  }
);
