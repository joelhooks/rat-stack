import { Schema } from "effect";

export const NOT_AN_ATTENDEE =
  "This email and workshop code don't match the attendee list. Use the email the workshop invite went to and the workshop code on your workshop calendar event.";

export class NotAnAttendee extends Schema.TaggedError<
  NotAnAttendee,
  { readonly brand: unique symbol }
>()(
  "NotAnAttendee",
  { message: Schema.Literal(NOT_AN_ATTENDEE) },
  { httpApiStatus: 403 }
) {}
