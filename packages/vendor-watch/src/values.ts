import * as Schema from "effect/Schema";

export const SurfaceKind = Schema.Literals(["openapi", "mcp", "docs", "llms"]);

export const SurfaceId = Schema.NonEmptyString.check(
  Schema.isPattern(/^[a-z0-9._-]+:(?<kind>openapi|mcp|docs|llms)$/u)
).pipe(Schema.brand("SurfaceId"));

export const SurfaceEntry = Schema.Struct({
  key: Schema.NonEmptyString,
  signature: Schema.NonEmptyString,
});

export const SurfaceDiff = Schema.Struct({
  added: Schema.Array(Schema.NonEmptyString),
  removed: Schema.Array(Schema.NonEmptyString),
  modified: Schema.Array(Schema.NonEmptyString),
});

export const ChangeDecisionKind = Schema.Literals([
  "pending",
  "keep",
  "snooze",
  "route-to-desk",
]);

export const VendorChangeEntry = Schema.Struct({
  surfaceId: SurfaceId,
  kind: SurfaceKind,
  sourceUrl: Schema.NonEmptyString,
  previousSha256: Schema.NullOr(Schema.NonEmptyString),
  contentSha256: Schema.NonEmptyString,
  diff: SurfaceDiff,
  decision: ChangeDecisionKind,
  decisionReason: Schema.NullOr(Schema.NonEmptyString),
  targetDesk: Schema.NullOr(Schema.NonEmptyString),
  observedAt: Schema.DateTimeUtcFromString,
});

export const computeSurfaceDiff = (
  previous: readonly (typeof SurfaceEntry.Type)[],
  next: readonly (typeof SurfaceEntry.Type)[]
): typeof SurfaceDiff.Type => {
  const prevMap = new Map(
    previous.map((entry) => [entry.key, entry.signature])
  );

  const nextMap = new Map(next.map((entry) => [entry.key, entry.signature]));

  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];

  for (const [key, sig] of nextMap.entries()) {
    const oldSig = prevMap.get(key);

    if (oldSig === undefined) {
      added.push(key);
    } else if (oldSig !== sig) {
      modified.push(key);
    }
  }

  for (const key of prevMap.keys()) {
    if (!nextMap.has(key)) {
      removed.push(key);
    }
  }

  return {
    added: added.toSorted(),
    removed: removed.toSorted(),
    modified: modified.toSorted(),
  };
};
