import {
  DecisionActor,
  DecisionActorPrincipal,
} from "@rat-stack/decision-domain/decision-actor.context";
import { RequireDecisionActor } from "@rat-stack/decision-domain/decision-actor.middleware";
import { Unauthorized } from "@rat-stack/decision-domain/unauthorized.rejection";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import * as Mac from "effect/crypto/Mac";
import type { JWTVerifyGetKey } from "jose";

import { accessKeys, verifyAccessJwt } from "./access-jwt.ts";
import type { DecisionCredentials } from "./credentials.ts";
import { verifySideChatToken } from "./side-chat-token.ts";

export type Actor = typeof DecisionActor.Type;

export type RequestHeaders = Readonly<Record<string, string | undefined>>;

export const personActionId = "t3-person-action";

export const accessHeader = "cf-access-jwt-assertion";

const encoder = new TextEncoder();

const bearerPattern = /^Bearer (?<token>\S+)$/u;

const sameSecret = (presented: string, expected: Redacted.Redacted) =>
  Mac.timingSafeEqual(
    encoder.encode(presented),
    encoder.encode(Redacted.value(expected))
  );

const isFromAnotherSite = ({ host, origin }: RequestHeaders) =>
  origin !== undefined &&
  (!URL.canParse(origin) || new URL(origin).host !== host);

export interface PrincipalsService {
  readonly sideChatEdits?: boolean;
  readonly sideChatClose?: boolean;
  readonly sideChatTie?: boolean;
  readonly sideChatAnswers?: boolean;
  readonly resolve: (
    headers: RequestHeaders
  ) => Effect.Effect<Option.Option<Actor>>;
}

const make = (
  credentials: DecisionCredentials,
  keys?: JWTVerifyGetKey
): PrincipalsService => {
  const { access, desks, personAction, sideChat, switchboard } = credentials;

  const person = (personId: string) =>
    DecisionActor.cases.Person.make({
      personId,
      ...(credentials.sideChatEdits === true
        ? { sideChatEdits: true }
        : undefined),
      ...(credentials.sideChatClose === true
        ? { sideChatClose: true }
        : undefined),
      ...(credentials.sideChatTie === true ? { sideChatTie: true } : undefined),
      ...(credentials.sideChatAnswers === true
        ? { sideChatAnswers: true }
        : undefined),
    });

  const opaque: readonly {
    readonly actor: Actor;
    readonly secret: Redacted.Redacted;
  }[] = [
    ...personAction.map((secret) => ({
      actor: person(personActionId),
      secret,
    })),
    ...Option.toArray(switchboard).map((secret) => ({
      actor: DecisionActor.cases.Switchboard.make({}),
      secret,
    })),
    ...desks.map(({ deskName, token }) => ({
      actor: DecisionActor.cases.Desk.make({ deskName }),
      secret: token,
    })),
  ];

  const signIn = access.pipe(
    Option.map((credential) => {
      const verificationKeys = keys ?? accessKeys(credential);

      return (assertion: string) =>
        verifyAccessJwt(credential, verificationKeys, assertion);
    })
  );

  const fromBearer = Effect.fnUntraced(function* fromBearer(
    authorization: string
  ): Effect.fn.Return<Option.Option<Actor>> {
    const token = bearerPattern.exec(authorization)?.groups?.token;

    if (token === undefined) {
      return Option.none();
    }

    const match = opaque.find(({ secret }) => sameSecret(token, secret));

    if (match !== undefined) {
      return Option.some(match.actor);
    }

    const sideChats = yield* Effect.all(
      sideChat.map((secret) => verifySideChatToken(secret, token))
    );

    return Option.firstSomeOf(sideChats);
  });

  const fromAccess = Effect.fnUntraced(function* fromAccess(
    headers: RequestHeaders
  ): Effect.fn.Return<Option.Option<Actor>> {
    const assertion = headers[accessHeader];

    if (
      assertion === undefined ||
      Option.isNone(signIn) ||
      isFromAnotherSite(headers)
    ) {
      return Option.none();
    }

    const email = yield* signIn.value(assertion);

    return email.pipe(Option.map(person));
  });

  return {
    sideChatEdits: credentials.sideChatEdits === true,
    sideChatClose: credentials.sideChatClose === true,
    sideChatTie: credentials.sideChatTie === true,
    sideChatAnswers: credentials.sideChatAnswers === true,
    resolve: Effect.fn("Principals.resolve")(function* resolve(headers) {
      return headers.authorization === undefined
        ? yield* fromAccess(headers)
        : yield* fromBearer(headers.authorization);
    }),
  };
};

export class Principals extends Context.Service<
  Principals,
  PrincipalsService
>()("@rat-stack/decision-server/principals") {
  static readonly from = (
    credentials: DecisionCredentials,
    keys?: JWTVerifyGetKey
  ) => Layer.sync(Principals, () => make(credentials, keys));
}

export const RequireDecisionActorLive = Layer.effect(
  RequireDecisionActor,
  Effect.gen(function* requireDecisionActor() {
    const principals = yield* Principals;

    return RequireDecisionActor.of(
      Effect.fnUntraced(function* requireActor(effect, { headers, rpc }) {
        const actor = yield* principals.resolve(headers);

        return Option.isSome(actor)
          ? yield* Effect.provideService(
              effect,
              DecisionActorPrincipal,
              actor.value
            )
          : yield* new Unauthorized({
              action: rpc._tag,
              reason: "unauthenticated",
              record: null,
            });
      })
    );
  })
);
