import { Effect } from "effect";
import type { JWTPayload } from "jose";

import type { IdentityRefused } from "../../src/index.ts";
import {
  leaveUnsigned,
  signToken,
  signWithPublicKeyAsSecret,
  signWithUnpublishedKey,
  swapPayload,
} from "./issuer.ts";
import { github, nowSeconds, supabaseRsa, vercel } from "./profiles.ts";
import type { ProfileCase } from "./profiles.ts";

export interface Fault {
  readonly name: string;
  readonly reason: IdentityRefused["reason"];
  readonly stage: IdentityRefused["stage"];
  readonly token: Effect.Effect<string>;
}

const without = (claims: JWTPayload, name: string): JWTPayload =>
  Object.fromEntries(Object.entries(claims).filter(([key]) => key !== name));

const tokenFault = (
  name: string,
  reason: Fault["reason"],
  token: Fault["token"]
): Fault => ({ name, reason, stage: "token", token });

const checkedByValue = new Map<string, Fault["reason"]>([
  ["aud", "audience"],
  ["iss", "issuer"],
]);

const strangers = [github, vercel, supabaseRsa];

export const commonFaults = ({
  algorithm,
  claims,
  required,
  span,
}: ProfileCase): readonly Fault[] => {
  const otherAlgorithm = algorithm === "RS256" ? "ES256" : "RS256";

  const altered = (changes: JWTPayload) =>
    signToken(algorithm, { ...claims, ...changes });

  return [
    tokenFault("an empty token", "malformed", Effect.succeed("")),
    tokenFault("two segments", "malformed", Effect.succeed("e30.e30")),
    tokenFault(
      "a key the issuer never published",
      "signature",
      signWithUnpublishedKey(algorithm, claims)
    ),
    tokenFault(
      "claims swapped under a real signature",
      "signature",
      signToken(algorithm, claims).pipe(
        Effect.map((token) =>
          swapPayload(token, { ...claims, exp: nowSeconds + 9000 })
        )
      )
    ),
    tokenFault(
      "an unknown key id",
      "unknown-key",
      signToken(algorithm, claims, "never-published")
    ),
    tokenFault("alg none", "algorithm", leaveUnsigned(claims)),
    tokenFault(
      "HS256 signed with the public key",
      "algorithm",
      signWithPublicKeyAsSecret(algorithm, claims)
    ),
    tokenFault(
      `a published ${otherAlgorithm} key`,
      "algorithm",
      signToken(otherAlgorithm, claims)
    ),
    tokenFault(
      "a longer issuer",
      "issuer",
      altered({ iss: `${String(claims.iss)}/` })
    ),
    tokenFault(
      "a longer audience",
      "audience",
      altered({ aud: `${String(claims.aud)}/` })
    ),
    tokenFault(
      "a one-item audience list",
      "audience",
      altered({ aud: [String(claims.aud)] })
    ),
    tokenFault(
      "an audience list that names another service too",
      "audience",
      altered({ aud: [String(claims.aud), "https://other.example"] })
    ),
    tokenFault(
      "a token five seconds past its end",
      "expired",
      altered({ exp: nowSeconds - 5 })
    ),
    tokenFault(
      "a token that starts in six seconds",
      "not-yet-valid",
      altered({ nbf: nowSeconds + 6 })
    ),
    tokenFault(
      "a token issued six seconds ahead",
      "not-yet-valid",
      altered({ iat: nowSeconds + 6 })
    ),
    ...required.map((name) =>
      tokenFault(
        `a token without ${name}`,
        "claims",
        signToken(algorithm, without(claims, name))
      )
    ),
    ...required.map((name) =>
      tokenFault(
        `${name} as an object`,
        checkedByValue.get(name) ?? "claims",
        altered({ [name]: { nested: true } })
      )
    ),
    ...strangers.flatMap((stranger) =>
      stranger.span === span
        ? []
        : [
            tokenFault(
              `a ${stranger.name} token`,
              "issuer",
              signToken(algorithm, {
                nbf: nowSeconds - 60,
                ...stranger.claims,
              })
            ),
          ]
    ),
  ];
};

const alteredGithub = (changes: JWTPayload) =>
  signToken("RS256", { ...github.claims, ...changes });

const githubFaults: readonly Fault[] = [
  ...["repository_id", "repository_owner_id", "run_attempt", "run_id"].map(
    (name) =>
      tokenFault(
        `${name} sent as a number`,
        "claims",
        alteredGithub({ [name]: Number(github.claims[name]) })
      )
  ),
  tokenFault(
    "a token more than ten minutes old",
    "too-old",
    alteredGithub({ iat: nowSeconds - 601 })
  ),
  tokenFault(
    "job_workflow_ref sent as a list",
    "claims",
    alteredGithub({ job_workflow_ref: [String(github.claims.workflow_ref)] })
  ),
  {
    name: "a job from a stranger's reusable workflow",
    reason: "not-granted",
    stage: "grant",
    token: alteredGithub({
      job_workflow_ref:
        "stranger/tools/.github/workflows/deploy.yml@refs/heads/trunk",
    }),
  },
  {
    name: "a pull request",
    reason: "not-granted",
    stage: "grant",
    token: alteredGithub({ event_name: "pull_request" }),
  },
];

const vercelFaults: readonly Fault[] = [
  {
    name: "a preview deployment",
    reason: "not-granted",
    stage: "grant",
    token: signToken("RS256", { ...vercel.claims, environment: "preview" }),
  },
  tokenFault(
    "the default Vercel audience",
    "audience",
    signToken("RS256", {
      ...vercel.claims,
      aud: "https://vercel.com/synthetic-team",
    })
  ),
];

const supabaseFaults = ({
  algorithm,
  claims,
}: ProfileCase): readonly Fault[] => [
  tokenFault(
    "an empty client id",
    "claims",
    signToken(algorithm, { ...claims, client_id: "" })
  ),
  {
    name: "another app's client id",
    reason: "not-granted",
    stage: "grant",
    token: signToken(algorithm, {
      ...claims,
      client_id: "9a8b7c6d-5e4f-4a2b-8c0d-9e8f7a6b5c4e",
    }),
  },
  {
    name: "an account off the list",
    reason: "not-granted",
    stage: "grant",
    token: signToken(algorithm, {
      ...claims,
      sub: "0b5e6c1a-7a1e-4f0c-9d57-2f0f6f1f5a12",
    }),
  },
];

const ownFaults = (profile: ProfileCase) => {
  if (profile === github) {
    return githubFaults;
  }

  return profile === vercel ? vercelFaults : supabaseFaults(profile);
};

export const faultsFor = (profile: ProfileCase): readonly Fault[] => [
  ...commonFaults(profile),
  ...ownFaults(profile),
];
