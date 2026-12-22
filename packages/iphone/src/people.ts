import { Option } from "effect";

import type { PersonLocation } from "./driver.js";

export const matchesPeopleRow = (name: string, attested: string) =>
  name.normalize("NFC") === attested.normalize("NFC");

export const matchesMapPin = (label: string, attested: string) =>
  matchesPeopleRow(label.replace(/, ?Map pin$/u, ""), attested);

const normalize = (text: string) => text.normalize("NFC").toLowerCase();

const tokens = (text: string) =>
  text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];

export const containsPeopleName = (names: readonly string[]) => {
  const words = new Set<string>();
  const literals: string[] = [];

  for (const name of names) {
    const normalized = normalize(name).trim();
    const parts = tokens(normalized);

    if (parts.length > 0) {
      for (const word of parts) {
        words.add(word);
      }
    } else if (normalized !== "") {
      literals.push(normalized);
    }
  }

  return (text: string) => {
    const normalized = normalize(text);

    return (
      tokens(normalized).some((word) => words.has(word)) ||
      literals.some((name) => normalized.includes(name))
    );
  };
};

type Location = typeof PersonLocation.Type;

export const filterPeopleMapText = (
  map: Location,
  otherNames: readonly string[]
) => {
  const containsName = containsPeopleName(otherNames);

  if (containsName(map.city) || containsName(map.region)) {
    return Option.none<Location>();
  }

  const { area, ...location } = map;

  const filtered = {
    ...location,
    features: location.features.filter(({ label }) => !containsName(label)),
    streets: location.streets.filter((line) => !containsName(line)),
  };

  return Option.some(
    area === undefined || containsName(area) ? filtered : { ...filtered, area }
  );
};
