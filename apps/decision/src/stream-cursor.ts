import { StreamCursor } from "@rat-stack/decision-domain/inbox-stream";
import { Option, Schema } from "effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

const decodeCursor = Schema.decodeUnknownOption(
  Schema.FiniteFromString.pipe(Schema.decodeTo(StreamCursor))
);

export const urlOf = ({
  url,
}: Pick<HttpServerRequest.HttpServerRequest, "url">) =>
  new URL(url, "https://decision.invalid");

export const sinceOf = (
  request: Pick<HttpServerRequest.HttpServerRequest, "headers" | "url">
) =>
  Option.getOrUndefined(
    decodeCursor(
      request.headers["last-event-id"] ??
        urlOf(request).searchParams.get("since")
    )
  );
