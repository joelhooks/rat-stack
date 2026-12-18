import type { Schema } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const markdown = (body: string) =>
  HttpServerResponse.text(body, {
    contentType: "text/markdown; charset=utf-8",
  });

export const json = (body: Schema.Json, contentType = "application/json") =>
  HttpServerResponse.jsonUnsafe(body, {
    contentType,
    headers: { "access-control-allow-origin": "*" },
  });
