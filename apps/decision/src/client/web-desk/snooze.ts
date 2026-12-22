import { DateTime, Schema } from "effect";

export const SnoozeOption = Schema.Literals([
  "fourHours",
  "tomorrow",
  "nextWeek",
]);

const morning = { hour: 9, minute: 0, second: 0, millisecond: 0 };

const monday = 1;

export const snoozeUntil = (
  option: typeof SnoozeOption.Type,
  now: DateTime.Utc,
  timeZone: string
): number => {
  if (option === "fourHours") {
    return DateTime.toEpochMillis(DateTime.add(now, { hours: 4 }));
  }

  const local = DateTime.setZone(now, DateTime.zoneMakeNamedUnsafe(timeZone));
  const { weekDay } = DateTime.toParts(local);
  const daysToMonday = (monday - weekDay + 7) % 7;

  const days =
    option === "tomorrow" ? 1 : daysToMonday + (daysToMonday < 2 ? 7 : 0);

  return DateTime.toEpochMillis(
    local.pipe(DateTime.add({ days }), DateTime.setParts(morning))
  );
};
