export type Verdict = "unknown" | "pass" | "fail";

export const meet = (a: Verdict, b: Verdict): Verdict => {
  if (a === "fail" || b === "fail") {
    return "fail";
  }

  return a === "pass" && b === "pass" ? "pass" : "unknown";
};

export const combineVerdicts = (evidence: readonly Verdict[]): Verdict => {
  let result: Verdict = "pass";

  for (const value of evidence) {
    result = meet(result, value);
  }

  return evidence.length === 0 ? "unknown" : result;
};

export const refineVerdict = (current: Verdict, evidence: Verdict): Verdict => {
  if (current === "fail" || evidence === "fail") {
    return "fail";
  }

  return current === "pass" || evidence === "pass" ? "pass" : "unknown";
};

export const verdictAllows = (verdict: Verdict) => verdict === "pass";

const seal = Symbol("reading");

const verified = new WeakSet();

export interface VerifiedReading<T> {
  readonly [seal]: symbol;
  readonly value: T;
  readonly verdict: Verdict;
}

export const isVerifiedReading = (
  reading: unknown
): reading is VerifiedReading<unknown> =>
  reading instanceof Object && verified.has(reading);

export const createReadingDecoder = <Raw, T>(
  decode: (raw: Raw) => T | undefined,
  judge: (value: T) => Verdict
) => {
  const token = Symbol("decoder");

  const read = (raw: Raw): VerifiedReading<T> | undefined => {
    if (
      raw === null ||
      raw === undefined ||
      raw === "" ||
      (Array.isArray(raw) && raw.length === 0)
    ) {
      return undefined;
    }

    const value = decode(raw);

    if (value === null || value === undefined) {
      return undefined;
    }

    const reading = Object.freeze({
      [seal]: token,
      value,
      verdict: judge(value),
    });

    verified.add(reading);

    return reading;
  };

  return Object.freeze({ read, [seal]: token });
};

export const evaluateGate = (
  decoder: { readonly [seal]: symbol },
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- A gate must reject arbitrary forged inputs by identity before accessing any fields.
  reading: unknown
): Verdict =>
  isVerifiedReading(reading) && reading[seal] === decoder[seal]
    ? reading.verdict
    : "unknown";

export const toCountsOnly = (
  rows: readonly { readonly verdict: Verdict }[]
): Readonly<Record<Verdict, number>> | undefined => {
  if (rows.length === 0) {
    return undefined;
  }

  const counts = { pass: 0, fail: 0, unknown: 0 };

  for (const row of rows) {
    if (row.verdict === "pass") {
      counts.pass += 1;
    } else if (row.verdict === "fail") {
      counts.fail += 1;
    } else {
      counts.unknown += 1;
    }
  }

  return counts;
};
