import { Effect, Match, Predicate, Schema } from "effect";
import type * as HttpApiError from "effect/http-api/HttpApiError";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as SchemaIssue from "effect/SchemaIssue";

const API_REFUSAL_DETAIL_MAX = 600;

const partNames: Record<HttpApiError.HttpApiSchemaError["kind"], string> = {
  Body: "body",
  Headers: "headers",
  Params: "path",
  Payload: "JSON body",
  Query: "query",
  ResponseHeaders: "response headers",
};

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const INPUT_FREE_REASON = "Invalid value";

const carriesInput = (issue: SchemaIssue.Issue): boolean =>
  SchemaIssue.hasInput(issue) ||
  Match.value(issue).pipe(
    Match.tagsExhaustive({
      AnyOf: (group) => group.issues.some(carriesInput),
      Composite: (group) => group.issues.some(carriesInput),
      Encoding: (wrapped) => carriesInput(wrapped.issue),
      Filter: (wrapped) => carriesInput(wrapped.issue),
      Forbidden: () => false,
      InvalidType: () => false,
      InvalidValue: () => false,
      MissingKey: () => false,
      OneOf: () => false,
      Pointer: (wrapped) => carriesInput(wrapped.issue),
      UnexpectedKey: () => false,
    })
  );

const pathText = (
  path: readonly (PropertyKey | { readonly key: PropertyKey })[]
) =>
  path
    .map((segment) =>
      Predicate.hasProperty(segment, "key") ? segment.key : segment
    )
    .map((key) =>
      Predicate.isNumber(key) ? `[${key}]` : `[${JSON.stringify(String(key))}]`
    )
    .join("");

const withoutFixStep = (text: string) =>
  text
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/\bFix:/gu, "fix:")
    .trim();

const issueDetail = (issue: SchemaIssue.Issue) => {
  const echoesInput = carriesInput(issue);

  const detail = withoutFixStep(
    formatIssues(issue)
      .issues.map(({ message, path }) => {
        const reason = echoesInput
          ? INPUT_FREE_REASON
          : message.trim().replace(/[.!?]$/u, "");

        return path === undefined || path.length === 0
          ? reason
          : `${reason} at ${pathText(path)}`;
      })
      .join("; ")
  );

  return detail.length > API_REFUSAL_DETAIL_MAX
    ? `${detail.slice(0, API_REFUSAL_DETAIL_MAX)}…`
    : detail;
};

export const apiRefusalMessage = (
  refusal: HttpApiError.HttpApiSchemaError,
  origin: string
) => {
  const detail = issueDetail(refusal.cause.issue);

  const failed =
    detail.length === 0 ? "It did not match the input schema" : detail;

  return `Request refused: the ${partNames[refusal.kind]} does not match the tool's input. ${failed}. Fix: correct that field and resend; every tool's input schema is in \`${origin}/openapi.json\`.`;
};

const ApiRefusalText = Schema.String.annotate({
  description:
    "The request did not match the tool's input. The text names each failing field, its path, and how to fix it.",
  httpApiStatus: 400,
  identifier: "InputRefused",
}).pipe(HttpApiSchema.asText({ contentType: "text/plain" }));

export const apiDecodeRefusal = (origin: string) => ({
  body: ApiRefusalText,
  render: (refusal: HttpApiError.HttpApiSchemaError) =>
    Effect.succeed(
      HttpServerResponse.text(apiRefusalMessage(refusal, origin), {
        contentType: "text/plain; charset=utf-8",
        status: 400,
      })
    ),
});
