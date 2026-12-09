import { Option } from "effect";

import { network64Of, normalizeClientIp } from "./interest-ip.js";

const gmailDomains: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
]);

export const personEmail = (email: string) => {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  const domain = trimmed.slice(at + 1);
  const [base = ""] = trimmed.slice(0, at).split("+");

  return gmailDomains.has(domain)
    ? `${base.replaceAll(".", "")}@gmail.com`
    : `${base}@${domain}`;
};

const streetWords = new Map([
  ["apartment", "apt"],
  ["avenue", "ave"],
  ["boulevard", "blvd"],
  ["court", "ct"],
  ["drive", "dr"],
  ["east", "e"],
  ["highway", "hwy"],
  ["lane", "ln"],
  ["north", "n"],
  ["place", "pl"],
  ["road", "rd"],
  ["south", "s"],
  ["street", "st"],
  ["suite", "ste"],
  ["west", "w"],
]);

const words = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word.length > 0)
    .map((word) => streetWords.get(word) ?? word);

const postalOf = (postalCode: string, country: string) => {
  const compact = postalCode.replaceAll(/[\s-]/gu, "").toUpperCase();

  return country === "US" ? compact.slice(0, 5) : compact;
};

export interface AddressParts {
  readonly line1: string;
  readonly line2?: string | undefined;
  readonly city: string;
  readonly postalCode: string;
  readonly country: string;
}

const unitWords: ReadonlySet<string> = new Set([
  "apt",
  "unit",
  "ste",
  "fl",
  "floor",
]);

const streetOf = (line1: string, line2: string) =>
  words(`${line1} ${line2}`.replaceAll(/c\/o/giu, " "))
    .filter((word) => !unitWords.has(word))
    .join("");

export const addressHintKey = (address: AddressParts) =>
  [
    streetOf(address.line1, address.line2 ?? ""),
    "|",
    ...words(address.city),
    "|",
    postalOf(address.postalCode, address.country),
    address.country,
  ].join(" ");

export const swagSourceOf = (raw: string | undefined) =>
  Option.map(normalizeClientIp(raw), (address) =>
    address.includes(":")
      ? Option.getOrElse(network64Of(address), () => address)
      : address
  );
