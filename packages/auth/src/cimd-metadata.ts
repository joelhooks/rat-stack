import { Effect, Option, Schema } from "effect";

import { CimdMetadataInvalid } from "./cimd-metadata-invalid.js";
import { CimdUrlRefused } from "./cimd-url-refused.js";

const blockedSuffix =
  /(?:^|\.)(?:localhost|local|internal|localdomain|lan|home\.arpa|metadata)$/u;

const metadataHost = /^metadata\.(?:goog|packet\.net|tencentyun\.com)$/u;

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

const publicHost = (hostname: string) => {
  const host = hostname.replace(/\.$/u, "");

  return (
    host.length <= 253 &&
    host.includes(".") &&
    !/\.\d+$/u.test(host) &&
    !blockedSuffix.test(host) &&
    !metadataHost.test(host) &&
    host.split(".").every((label) => dnsLabel.test(label))
  );
};

const strictHttps = /^https:\/\/[^/?#@]+(?:[/?]|$)/iu;

const invalidSyntax = /[\p{Cc}\s\\#]|%(?![\da-f]{2})/iu;

export const canonicalClientId = Effect.fn("Cimd.canonicalClientId")(
  function* canonicalClientId(input: string) {
    const url = URL.parse(input);

    if (
      !url ||
      !strictHttps.test(input) ||
      invalidSyntax.test(input) ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !/[^/]/u.test(url.pathname)
    ) {
      return yield* new CimdUrlRefused({ reason: "url" });
    }

    if (!publicHost(url.hostname)) {
      return yield* new CimdUrlRefused({ reason: "host" });
    }

    return url.href;
  }
);

const field = Schema.NonEmptyString.check(Schema.isTrimmed());

const uri = field.check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value);

    return (
      url !== null &&
      !invalidSyntax.test(value) &&
      !url.username &&
      !url.password
    );
  })
);

const redirectUri = uri.check(
  Schema.isPattern(/^(?!file:|javascript:|data:)[a-z][a-z\d+.-]*:\//iu)
);

const webUri = uri.check(Schema.isPattern(strictHttps));

const scope = field.check(
  Schema.isPattern(
    /^[\u0021\u0023-\u005B\u005D-\u007E]+(?: [\u0021\u0023-\u005B\u005D-\u007E]+)*$/u
  )
);

export const CimdMetadata = Schema.Struct({
  client_id: webUri,
  client_name: field,
  redirect_uris: Schema.NonEmptyArray(redirectUri),
  grant_types: Schema.optional(Schema.NonEmptyArray(field)),
  response_types: Schema.optional(Schema.NonEmptyArray(field)),
  token_endpoint_auth_method: Schema.optional(field),
  scope: Schema.optional(scope),
  client_uri: Schema.optional(webUri),
  logo_uri: Schema.optional(webUri),
  jwks_uri: Schema.optional(webUri),
  policy_uri: Schema.optional(webUri),
  tos_uri: Schema.optional(webUri),
  contacts: Schema.optional(Schema.Array(field)),
});

const decodeDocument = Schema.decodeOption(Schema.fromJsonString(CimdMetadata));

export const parseMetadata = Effect.fn("Cimd.parseMetadata")(
  function* parseMetadata(clientId: string, bytes: Uint8Array) {
    const text = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      catch: () => new CimdMetadataInvalid({ reason: "document" }),
    });

    const decoded = decodeDocument(text);

    if (Option.isNone(decoded)) {
      return yield* new CimdMetadataInvalid({ reason: "document" });
    }

    const metadata = decoded.value;

    if (metadata.client_id !== clientId) {
      return yield* new CimdMetadataInvalid({ reason: "client_id" });
    }

    for (const value of Object.values(metadata)) {
      if (Array.isArray(value)) {
        Object.freeze(value);
      }
    }

    return Object.freeze(metadata);
  }
);
