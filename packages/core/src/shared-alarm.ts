import { Option, Result, Schema } from "effect";

const Obligation = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("active"),
    deadline: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
  Schema.Struct({ status: Schema.Literals(["completed", "cleared"]) }),
]);

const decodeObligations = Schema.decodeUnknownResult(
  Schema.Record(Schema.String, Obligation)
);

interface AlarmObligation {
  readonly status: (typeof Obligation.Type)["status"];
  readonly deadline?: number | null | undefined;
}

export const reconcileAlarmDeadline = (
  obligations: Readonly<Record<string, AlarmObligation>>
) =>
  Result.map(decodeObligations(obligations), (validated) => {
    let earliest: number | undefined;

    for (const obligation of Object.values(validated)) {
      if (
        obligation.status === "active" &&
        (earliest === undefined || obligation.deadline < earliest)
      ) {
        earliest = obligation.deadline;
      }
    }

    return Option.fromUndefinedOr(earliest);
  });
