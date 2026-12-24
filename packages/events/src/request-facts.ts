import { Result } from "effect";

export const CAPTURED_QUERY_KEYS: ReadonlySet<string> = new Set([
  "ref",
  "utm_campaign",
  "utm_content",
  "utm_medium",
  "utm_source",
  "utm_term",
]);

const MAX_VALUES_PER_KEY = 10;

const MAX_VALUE_LENGTH = 512;

const EMAIL = /[^\s/]+@[^\s@/]+\.[^\s@/]+/u;

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;

const NUMERIC_ID = /^\d{4,}$/u;

const YEAR = /^(?:19|20)\d{2}$/u;

const FILE_EXTENSION = /\.[\da-z]{1,5}$/iu;

const HEX = /^[\da-f]+$/iu;

const BASE64URL_CHARACTERS = /[\w=-]/gu;

const SEPARATORS = /[_-]/gu;

const DIGITS = /\d/gu;

const TOKEN_MIN_LENGTH = 16;

const decoded = (text: string) =>
  Result.getOrElse(
    Result.try(() => decodeURIComponent(text)),
    () => text
  );

const holdsEmail = (text: string) =>
  EMAIL.test(text) || EMAIL.test(decoded(text));

export const capturedQuery = (params: URLSearchParams) => {
  const grouped = new Map<string, string[]>();

  for (const [key, value] of params) {
    const values = grouped.get(key) ?? [];

    if (
      CAPTURED_QUERY_KEYS.has(key) &&
      !holdsEmail(value) &&
      values.length < MAX_VALUES_PER_KEY
    ) {
      grouped.set(key, [...values, value.slice(0, MAX_VALUE_LENGTH)]);
    }
  }

  return Object.fromEntries(grouped);
};

const share = (segment: string, characters: RegExp) =>
  (segment.length - segment.replaceAll(characters, "").length) / segment.length;

const isToken = (segment: string) =>
  segment.length >= TOKEN_MIN_LENGTH &&
  !FILE_EXTENSION.test(segment) &&
  (HEX.test(segment) ||
    (share(segment, BASE64URL_CHARACTERS) >= 0.9 &&
      share(segment, SEPARATORS) <= 0.1 &&
      /\d/u.test(segment) &&
      ((/[a-z]/u.test(segment) && /[A-Z]/u.test(segment)) ||
        share(segment, DIGITS) >= 0.2)));

const maskSegment = (raw: string) => {
  const segment = decoded(raw);

  if (holdsEmail(segment)) {
    return ":email";
  }

  return UUID.test(segment) ||
    (NUMERIC_ID.test(segment) && !YEAR.test(segment)) ||
    isToken(segment)
    ? ":id"
    : raw;
};

export const maskedPath = (path: string) =>
  path.split("/").map(maskSegment).join("/");

const originAndPath = (url: URL) => `${url.origin}${maskedPath(url.pathname)}`;

export const referrerOf = (value: string | undefined) =>
  value !== undefined && URL.canParse(value)
    ? originAndPath(new URL(value))
    : undefined;

type RequestFact =
  | boolean
  | number
  | string
  | Readonly<Record<string, readonly string[]>>
  | undefined;

export const withoutUndefined = (
  record: Readonly<Record<string, RequestFact>>
) =>
  Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined)
  );
