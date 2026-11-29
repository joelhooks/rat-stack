import { Schema } from "effect";

export const WikiId = Schema.NonEmptyString.pipe(Schema.brand("WikiId"));

export const Revision = Schema.Natural;

export const WikiSource = Schema.Struct({
  sourcePath: Schema.NonEmptyString,
  text: Schema.String,
});

export const AuthoredRedirect = Schema.Struct({
  destination: Schema.NonEmptyString,
  sourcePath: Schema.NonEmptyString,
  line: Schema.Int.check(Schema.isGreaterThan(0)),
});

export const UpsertPage = Schema.TaggedStruct("UpsertPage", {
  route: Schema.NonEmptyString,
  ...WikiSource.fields,
});

export const RenamePage = Schema.TaggedStruct("RenamePage", {
  from: Schema.NonEmptyString,
  to: Schema.NonEmptyString,
  sourcePath: Schema.NonEmptyString,
});

export const DeletePage = Schema.TaggedStruct("DeletePage", {
  route: Schema.NonEmptyString,
});

export const PutRedirect = Schema.TaggedStruct("PutRedirect", {
  route: Schema.NonEmptyString,
  ...AuthoredRedirect.fields,
});

export const DeleteRedirect = Schema.TaggedStruct("DeleteRedirect", {
  route: Schema.NonEmptyString,
});

export const WikiChanges = Schema.Array(
  Schema.Union([
    UpsertPage,
    RenamePage,
    DeletePage,
    PutRedirect,
    DeleteRedirect,
  ])
).check(Schema.isMinLength(1), Schema.isMaxLength(128));

export const RevisionDelta = Schema.Struct({
  revision: Revision,
  restoredRevision: Schema.NullOr(Revision),
  pages: Schema.Array(
    Schema.Struct({
      route: Schema.NonEmptyString,
      value: Schema.NullOr(WikiSource),
    })
  ),
  redirects: Schema.Array(
    Schema.Struct({
      route: Schema.NonEmptyString,
      value: Schema.NullOr(AuthoredRedirect),
    })
  ),
});

export const WikiHead = Schema.Struct({
  revision: Revision,
  pages: Schema.Record(Schema.String, WikiSource),
  redirects: Schema.Record(Schema.String, AuthoredRedirect),
});

export const WikiState = Schema.Struct({
  head: WikiHead,
  history: Schema.Array(RevisionDelta),
});

export const emptyHead = (): typeof WikiHead.Type => ({
  revision: 0,
  pages: {},
  redirects: {},
});
