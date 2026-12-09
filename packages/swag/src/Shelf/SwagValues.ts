import * as Mac from "effect/crypto/Mac";
import * as Schema from "effect/Schema";

export const DAY_MILLIS = 24 * 60 * 60 * 1000;

export const PENDING_DAYS = 14;

export const SHIPPED_RETENTION_DAYS = 30;

export const SOURCE_LIMIT = 3;

export const ADDRESS_LIMIT = 2;

export const QUEUE_FACTOR = 3;

export const SWAG_SIZES = {
  shirt: ["s", "m", "l", "xl", "2xl"],
  hat: ["one-size"],
} as const;

export const SWAG_SKUS = [
  "shirt-s",
  "shirt-m",
  "shirt-l",
  "shirt-xl",
  "shirt-2xl",
  "hat-one-size",
] as const;

export const Sku = Schema.Literals(SWAG_SKUS).annotate({
  description: "One item in one size: shirt-s to shirt-2xl, or hat-one-size.",
});

export const Country = Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/u))
  .pipe(Schema.brand("Swag/Country"))
  .annotate({ description: "An ISO 3166-1 alpha-2 country code." });

export const RequestId = Schema.String.check(
  Schema.isPattern(/^swag_[0-9a-f]{32}$/u)
)
  .pipe(Schema.brand("Swag/RequestId"))
  .annotate({ description: "A swag request id: 128 random-looking bits." });

export const Kid = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u))
  .pipe(Schema.brand("Swag/Kid"))
  .annotate({ description: "The id of the drop key that sealed a contact." });

const hex64 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const PersonKey = hex64.pipe(Schema.brand("Swag/PersonKey")).annotate({
  description:
    "A keyed HMAC of one normalized field under the drop's pepper; never the field itself.",
});

export const SecretDigest = hex64.pipe(Schema.brand("Swag/SecretDigest"));

export const ContactDigest = hex64.pipe(Schema.brand("Swag/ContactDigest"));

export const RequestStatus = Schema.Literals([
  "pending",
  "approved",
  "shipped",
  "declined",
  "expired",
  "withdrawn",
  "cancelled",
]);

export const DeclineReason = Schema.Literals([
  "not_eligible",
  "duplicate",
  "not_shipping",
  "unrecoverable_contact",
  "other",
]);

export const ReleasedFrom = Schema.Literals(["pending", "approved"]);

const encoder = new TextEncoder();

export const constantTimeEqual = (left: string, right: string) =>
  left.length === right.length &&
  Mac.timingSafeEqual(encoder.encode(left), encoder.encode(right));
