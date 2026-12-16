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

export type GateVerdict = Verdict | "retired";

export const meetGate = (a: GateVerdict, b: GateVerdict): GateVerdict => {
  if (a === "retired") {
    return b;
  }

  return b === "retired" ? a : meet(a, b);
};

export const combineGateVerdicts = (
  gates: readonly GateVerdict[]
): GateVerdict => {
  let result: GateVerdict = "retired";

  for (const gate of gates) {
    result = meetGate(result, gate);
  }

  return gates.length === 0 ? "unknown" : result;
};

export const gateVerdictAllows = (gate: GateVerdict) => gate === "pass";

export interface EvidenceAssessment {
  readonly verdict: Verdict;
  readonly completeness: "complete" | "partial" | "empty";
  readonly observedCount: number;
  readonly unknownCount: number;
  readonly retiredCount: number;
}

export const assessEvidenceCompleteness = (
  gates: readonly GateVerdict[]
): EvidenceAssessment => {
  let combined: GateVerdict = "retired";
  let observedCount = 0;
  let unknownCount = 0;
  let retiredCount = 0;

  for (const gate of gates) {
    combined = meetGate(combined, gate);

    if (gate === "retired") {
      retiredCount += 1;
    } else if (gate === "pass" || gate === "fail") {
      observedCount += 1;
    } else {
      unknownCount += 1;
    }
  }

  let completeness: EvidenceAssessment["completeness"] = "empty";

  if (observedCount > 0) {
    completeness = unknownCount > 0 ? "partial" : "complete";
  }

  return {
    verdict: combined === "retired" ? "unknown" : combined,
    completeness,
    observedCount,
    unknownCount,
    retiredCount,
  };
};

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
