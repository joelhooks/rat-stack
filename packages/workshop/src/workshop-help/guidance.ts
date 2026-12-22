import type { GuideRow } from "@rat-stack/core/workshop-content";

import type { GuideEntry } from "./contracts.js";

const escaped = (keyword: string) =>
  keyword.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

const mentions = (text: string, keyword: string) =>
  new RegExp(
    String.raw`(?<![a-z0-9])${escaped(keyword.toLowerCase())}(?![a-z0-9])`,
    "u"
  ).test(text);

export const guidanceFor = (
  rows: readonly (typeof GuideRow.Type)[],
  step: number,
  text: string
): readonly (typeof GuideEntry.Type)[] => {
  const lowered = text.toLowerCase();

  return rows.flatMap(({ fix, keywords, steps, symptom, tested }) =>
    steps.includes(step) &&
    (keywords.length === 0 ||
      keywords.some((keyword) => mentions(lowered, keyword)))
      ? [{ fix, steps, symptom, tested }]
      : []
  );
};
