/* oxlint-disable eslint/max-classes-per-file -- The X failure vocabulary is one public schema. */
import { Schema } from "effect";

import { EpochMillis } from "./schemas.js";

export class RateLimited extends Schema.TaggedError<
  RateLimited,
  { readonly brand: unique symbol }
>()("RateLimited", { resetAt: EpochMillis }) {
  override get message() {
    return `The X read was rate limited. Retry after resetAt=${this.resetAt} (Unix milliseconds).`;
  }
}

export class Unauthorized extends Schema.TaggedError<
  Unauthorized,
  { readonly brand: unique symbol }
>()("Unauthorized", {}) {
  override readonly message = "The X read is not authorized.";
}

export class NotFound extends Schema.TaggedError<
  NotFound,
  { readonly brand: unique symbol }
>()("NotFound", {}) {
  override readonly message = "X did not return the requested resource.";
}

export class Unavailable extends Schema.TaggedError<
  Unavailable,
  { readonly brand: unique symbol }
>()("Unavailable", {}) {
  override readonly message = "The X read could not be completed safely.";
}

export class OutsideWindow extends Schema.TaggedError<
  OutsideWindow,
  { readonly brand: unique symbol }
>()("OutsideWindow", { earliest: EpochMillis, until: EpochMillis }) {
  override get message() {
    return `The requested start is outside the available window. Choose a Unix time in milliseconds at or after ${this.earliest} and before ${this.until}.`;
  }
}

export class InvalidRegex extends Schema.TaggedError<
  InvalidRegex,
  { readonly brand: unique symbol }
>()("InvalidRegex", {}) {
  override readonly message =
    "The regex is not supported. Use RE2 syntax without backreferences or lookaround.";
}

export const ReadFailure = Schema.Union([
  RateLimited,
  Unauthorized,
  NotFound,
  Unavailable,
  OutsideWindow,
  InvalidRegex,
]);

export const ProviderFailure = Schema.Union([
  RateLimited,
  Unauthorized,
  NotFound,
  Unavailable,
  OutsideWindow,
]);
