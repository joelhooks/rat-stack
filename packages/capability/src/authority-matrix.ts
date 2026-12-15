import { Effect, Schema } from "effect";

export const PrincipalKind = Schema.Literals([
  "session",
  "local-jwt",
  "federated-jwt",
  "oauth",
]);

export const TrustTier = Schema.Literals([
  "owner",
  "internal-member",
  "external-collaborator",
  "unauthenticated",
]);

export const ResourceKind = Schema.Literals([
  "personal-workspace",
  "member-workspace",
  "managed-workspace",
  "channel",
  "inbox",
  "org-policy",
]);

export const ActionClass = Schema.Literals([
  "read",
  "write-post",
  "claim",
  "inbox-deliver",
  "inbox-read",
  "inbox-wake",
  "grant-mutate",
  "policy-admin",
]);

type Action = typeof ActionClass.Type;

export const SurfaceKind = Schema.Literals([
  "session",
  "http",
  "rpc",
  "mcp",
  "cli",
  "code-mode",
]);

export const AuthorityVerdict = Schema.Literals([
  "allow",
  "deny:unauthenticated",
  "deny:forbidden",
  "deny:unknown-fail-closed",
]);

export type Verdict = typeof AuthorityVerdict.Type;

export const AuthorityInput = Schema.Struct({
  role: TrustTier,
  via: PrincipalKind,
  resource: ResourceKind,
  action: ActionClass,
  surface: SurfaceKind,
  surfaces: Schema.optionalKey(Schema.Array(SurfaceKind)),
  stateStatus: Schema.Literals([
    "known",
    "unknown",
    "missing",
    "expired",
    "unreachable",
  ]),
  grantRevision: Schema.Natural,
  currentGrantRevision: Schema.Natural,
  revocationEpoch: Schema.Natural,
  currentRevocationEpoch: Schema.Natural,
  resourceGrant: Schema.Array(ActionClass),
  scopes: Schema.optionalKey(Schema.Array(Schema.String)),
  ownerBound: Schema.optionalKey(Schema.Boolean),
  ownInbox: Schema.optionalKey(Schema.Boolean),
  peerGrant: Schema.optionalKey(
    Schema.Literals([
      "active",
      "reverse",
      "absent",
      "expired",
      "revoked",
      "unknown",
    ])
  ),
  publicRead: Schema.optionalKey(Schema.Boolean),
  explicitClaimElevation: Schema.optionalKey(Schema.Boolean),
  channelCreation: Schema.optionalKey(Schema.Boolean),
});

export type AuthorityFacts = typeof AuthorityInput.Type;

const administrative = (action: Action) =>
  action === "grant-mutate" || action === "policy-admin";

const roleAllows = ({
  role,
  action,
  explicitClaimElevation,
  channelCreation,
}: AuthorityFacts) => {
  if (administrative(action) || channelCreation === true) {
    return role === "owner";
  }

  if (role === "external-collaborator") {
    return (
      action === "read" ||
      action === "write-post" ||
      action === "inbox-deliver" ||
      (action === "claim" && explicitClaimElevation === true)
    );
  }

  return role === "owner" || role === "internal-member";
};

const consented = ({ resource, action, scopes = [] }: AuthorityFacts) => {
  const domain = {
    channel: "board",
    inbox: "inbox",
    "personal-workspace": "space",
    "member-workspace": "space",
    "managed-workspace": "space",
    "org-policy": "space",
  }[resource];

  const operation = {
    read: "read",
    "write-post": "write",
    claim: "claim",
    "inbox-deliver": "deliver",
    "inbox-read": "read",
    "inbox-wake": "wake",
    "grant-mutate": "grant-mutate",
    "policy-admin": "policy-admin",
  }[action];

  return (
    scopes.includes(`${domain}:${operation}`) ||
    (!administrative(action) && scopes.includes(`${domain}:*`))
  );
};

const credentialAllows = (input: AuthorityFacts) => {
  const { via, action, ownerBound, role } = input;

  if (via === "oauth") {
    return consented(input);
  }

  if (via === "session") {
    return action !== "inbox-deliver" && action !== "inbox-read";
  }

  if (via === "federated-jwt") {
    return role === "external-collaborator" && action !== "claim";
  }

  return (
    (!administrative(action) || ownerBound === true) &&
    (role !== "external-collaborator" || action !== "claim")
  );
};

const resourceAllows = ({
  action,
  resource,
  resourceGrant,
  ownInbox,
  peerGrant,
}: AuthorityFacts) => {
  if (!resourceGrant.includes(action)) {
    return false;
  }

  if (resource === "inbox") {
    return (
      (action === "inbox-read" && ownInbox === true) ||
      (action === "inbox-deliver" && peerGrant === "active")
    );
  }

  if (resource === "org-policy") {
    return administrative(action);
  }

  return (
    action === "read" ||
    action === "write-post" ||
    action === "claim" ||
    action === "grant-mutate"
  );
};

const completeFacts = Schema.is(AuthorityInput);

export const evaluateAuthority = (input: AuthorityFacts): Verdict => {
  if (
    !completeFacts(input) ||
    input.stateStatus !== "known" ||
    input.grantRevision !== input.currentGrantRevision ||
    input.revocationEpoch !== input.currentRevocationEpoch ||
    (input.action === "inbox-deliver" && input.peerGrant === "unknown")
  ) {
    return "deny:unknown-fail-closed";
  }

  const reachable =
    input.surfaces === undefined || input.surfaces.includes(input.surface);

  if (input.role === "unauthenticated") {
    return reachable &&
      input.publicRead === true &&
      input.action === "read" &&
      input.resource !== "inbox" &&
      input.resource !== "org-policy"
      ? "allow"
      : "deny:unauthenticated";
  }

  return reachable &&
    roleAllows(input) &&
    credentialAllows(input) &&
    resourceAllows(input)
    ? "allow"
    : "deny:forbidden";
};

export const AuthorityVector = Schema.Struct({
  id: Schema.NonEmptyString,
  input: AuthorityInput,
  expected: AuthorityVerdict,
});

export type AuthorityCase = typeof AuthorityVector.Type;

export const AuthorityVectors = Schema.NonEmptyArray(AuthorityVector).check(
  Schema.makeFilter(
    (vectors) =>
      new Set(vectors.map(({ id }) => id)).size === vectors.length ||
      "Duplicate authority vector id"
  )
);

export type AuthorityPdp<E = never, R = never> = (
  input: AuthorityFacts
) => Verdict | Effect.Effect<Verdict, E, R>;

export interface AuthorityMismatch {
  readonly id: string;
  readonly expected: Verdict;
  readonly actual: Verdict;
}

export const verifyAuthorityPdp = Effect.fnUntraced(
  function* verifyAuthorityPdp<E = never, R = never>(
    pdp: AuthorityPdp<E, R>,
    vectors: Schema.Json | readonly AuthorityCase[]
  ) {
    const cases = yield* Schema.decodeUnknownEffect(AuthorityVectors)(vectors);
    const mismatches: AuthorityMismatch[] = [];

    for (const { id, input, expected } of cases) {
      const result = pdp(input);
      const actual = Effect.isEffect(result) ? yield* result : result;

      if (actual !== expected) {
        mismatches.push({ actual, expected, id });
      }
    }

    return {
      total: cases.length,
      passed: cases.length - mismatches.length,
      mismatches,
    };
  }
);
