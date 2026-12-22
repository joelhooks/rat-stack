import { Clock, Effect, Match, Redacted, Schema } from "effect";
import type { Layer } from "effect";

import { AccessGate } from "./gate.js";
import type { GateDecisionValue, PassphraseGateOptions } from "./gate.js";

const Milliseconds = Schema.Natural;

const GateOptions = Schema.Struct({
  passphrase: Schema.NonEmptyString,
  signingSecret: Schema.optionalKey(Schema.NonEmptyString),
  allowBearer: Schema.optionalKey(Schema.Boolean),
  secureCookie: Schema.optionalKey(Schema.Boolean),
  cookieName: Schema.optionalKey(Schema.NonEmptyString),
  queryParam: Schema.optionalKey(Schema.NonEmptyString),
  ttlSeconds: Schema.optionalKey(Schema.Natural),
});

const Session = Schema.TaggedStruct("Session", {
  issuedAt: Milliseconds,
  issuer: Schema.optionalKey(GateOptions),
  tamper: Schema.optionalKey(
    Schema.Literals(["payload", "signature", "extra-segment"])
  ),
});

type SessionCredential = typeof Session.Type;

const Credential = Schema.Union([
  Schema.TaggedStruct("None", {}),
  Schema.TaggedStruct("Bearer", { token: Schema.String }),
  Schema.TaggedStruct("RawCookie", { cookie: Schema.String }),
  Session,
]);

const Cookie = Schema.Struct({
  name: Schema.NonEmptyString,
  attributes: Schema.Array(Schema.String),
});

const Observation = Schema.Union([
  Schema.TaggedStruct("Allowed", {
    via: Schema.Literals(["bearer", "cookie"]),
  }),
  Schema.TaggedStruct("Challenge", {
    reason: Schema.Literals(["invalid-credentials", "missing-credentials"]),
  }),
  Schema.TaggedStruct("BootstrapRedirect", {
    location: Schema.String,
    cookie: Cookie,
  }),
]);

export const AccessGateVector = Schema.Struct({
  id: Schema.NonEmptyString,
  now: Milliseconds,
  options: GateOptions,
  input: Schema.Struct({ url: Schema.String, credential: Credential }),
  expect: Observation,
});

export const AccessGateVectors = Schema.Struct({
  version: Schema.Literal(1),
  cases: Schema.NonEmptyArray(AccessGateVector),
});

const sameObservation = Schema.toEquivalence(Observation);

const swapFirst = (text: string) =>
  `${text.startsWith("A") ? "B" : "A"}${text.slice(1)}`;

const tamperWith = (token: string, tamper: SessionCredential["tamper"]) => {
  const [payload = "", signature = ""] = token.split(".");

  return Match.value(tamper).pipe(
    Match.when("payload", () => `${swapFirst(payload)}.${signature}`),
    Match.when("signature", () => `${payload}.${swapFirst(signature)}`),
    Match.when("extra-segment", () => `${token}.${signature}`),
    Match.orElse(() => token)
  );
};

const splitCookie = (header: string) => {
  const [pair = "", ...attributes] = header.split("; ");
  const separator = pair.indexOf("=");

  return {
    name: pair.slice(0, separator),
    token: pair.slice(separator + 1),
    attributes,
  };
};

const observe = (decision: GateDecisionValue) =>
  Match.valueTags(decision, {
    Allowed: ({ via }) => ({ _tag: "Allowed" as const, via }),
    Challenge: ({ reason }) => ({ _tag: "Challenge" as const, reason }),
    BootstrapRedirect: ({ location, setCookie }) => {
      const { name, attributes } = splitCookie(setCookie);

      return {
        _tag: "BootstrapRedirect" as const,
        location,
        cookie: { name, attributes },
      };
    },
  });

const isObservation = Schema.is(Observation);

export const runAccessGateVectors = Effect.fn("PrivateWiki.conformance.run")(
  function* runAccessGateVectors<E, R>(
    vectors: typeof AccessGateVectors.Type,
    open: (options: PassphraseGateOptions) => Layer.Layer<AccessGate, E, R>
  ) {
    const clock = yield* Clock.Clock;
    const ids = new Set<string>();

    const at = (now: number) =>
      Effect.provideService(Clock.Clock, {
        currentTimeMillis: Effect.succeed(now),
        currentTimeMillisUnsafe: () => now,
        currentTimeNanos: clock.currentTimeNanos,
        currentTimeNanosUnsafe: clock.currentTimeNanosUnsafe.bind(clock),
        sleep: clock.sleep.bind(clock),
        monotonicTimeNanos: clock.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: clock.monotonicTimeNanosUnsafe.bind(clock),
      });

    const gate = ({
      passphrase,
      signingSecret,
      ...options
    }: typeof GateOptions.Type) =>
      open({
        ...options,
        passphrase: Redacted.make(passphrase),
        signingSecret:
          signingSecret === undefined
            ? undefined
            : Redacted.make(signingSecret),
      });

    const issueSession = Effect.fnUntraced(function* issueSession(
      { issuedAt, issuer, tamper }: SessionCredential,
      options: typeof GateOptions.Type
    ) {
      const signer = issuer ?? options;

      const setCookie = yield* AccessGate.use(({ authenticate }) =>
        authenticate(signer.passphrase)
      ).pipe(Effect.provide(gate(signer)), at(issuedAt));

      const { name, token } = splitCookie(setCookie);

      return { cookie: `${name}=${tamperWith(token, tamper)}` };
    });

    const headersFor = ({ input, options }: typeof AccessGateVector.Type) =>
      Match.valueTags(input.credential, {
        None: () => Effect.succeed({}),
        Bearer: ({ token }) =>
          Effect.succeed({ authorization: `Bearer ${token}` }),
        RawCookie: ({ cookie }) => Effect.succeed({ cookie }),
        Session: (credential) => issueSession(credential, options),
      });

    return yield* Effect.forEach(
      vectors.cases,
      Effect.fnUntraced(function* runVector(
        vector: typeof AccessGateVector.Type
      ) {
        const { id, input, now, options } = vector;
        const failures: string[] = ids.has(id) ? ["duplicate id"] : [];
        ids.add(id);

        const headers = yield* headersFor(vector);

        const decision = yield* AccessGate.use(({ check }) =>
          check(new Request(input.url, { headers }))
        ).pipe(Effect.provide(gate(options)), at(now));

        const actual = observe(decision);

        if (!isObservation(actual) || !sameObservation(actual, vector.expect)) {
          failures.push("expect");
        }

        return { id, failures };
      }),
      { concurrency: 1 }
    );
  }
);
