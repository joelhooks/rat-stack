import { Effect } from "effect";
import type * as HttpApiError from "effect/http-api/HttpApiError";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const API_REFUSAL_DETAIL_MAX = 600;

const partNames: Record<HttpApiError.HttpApiSchemaError["kind"], string> = {
  Body: "body",
  Headers: "headers",
  Params: "path",
  Payload: "JSON body",
  Query: "query",
  ResponseHeaders: "response headers",
};

const issueDetail = (message: string) => {
  const lines = message
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const paths = lines.filter((line) => line.startsWith("at "));

  const reasons = lines
    .filter((line) => !line.startsWith("at "))
    .map((line) => line.replace(/[.!?]$/u, ""));

  const detail = [
    reasons.join("; "),
    paths.length === 0 ? "" : ` (${paths.join(", ")})`,
  ].join("");

  return detail.length > API_REFUSAL_DETAIL_MAX
    ? `${detail.slice(0, API_REFUSAL_DETAIL_MAX)}…`
    : detail;
};

export const apiRefusalMessage = (refusal: HttpApiError.HttpApiSchemaError) => {
  const detail = issueDetail(refusal.cause.message);

  const failed =
    detail.length === 0 ? "It did not match the input schema" : detail;

  return `Request refused: the ${partNames[refusal.kind]} does not match the tool's input. ${failed}. Fix: correct that field and resend; every tool's input schema is in \`https://ratstack.sh/openapi.json\`.`;
};

export const renderApiRefusal = (refusal: HttpApiError.HttpApiSchemaError) =>
  Effect.succeed(
    HttpServerResponse.text(apiRefusalMessage(refusal), {
      contentType: "text/plain; charset=utf-8",
      status: 400,
    })
  );
