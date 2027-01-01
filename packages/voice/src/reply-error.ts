import { Cause, Predicate, Schema } from "effect";

import { ReplyErrorType } from "./contracts.js";
import { CallRefused } from "./errors.js";

export const knownErrorType = Schema.is(ReplyErrorType);

const isRefusal = Schema.is(CallRefused);

export const replyErrorType = (
  cause: Cause.Cause<unknown>
): typeof ReplyErrorType.Type => {
  const [reason] = cause.reasons;

  if (!reason) {
    return "Unknown";
  }

  if (Cause.isInterruptReason(reason)) {
    return "Interrupt";
  }

  const error = Cause.isFailReason(reason) ? reason.error : reason.defect;

  if (isRefusal(error) && knownErrorType(error.errorType)) {
    return error.errorType;
  }

  const tag = Predicate.hasProperty(error, "_tag") ? error._tag : undefined;

  if (knownErrorType(tag)) {
    return tag;
  }

  if (error instanceof TypeError) {
    return "TypeError";
  }

  if (error instanceof RangeError) {
    return "RangeError";
  }

  if (error instanceof SyntaxError) {
    return "SyntaxError";
  }

  if (error instanceof ReferenceError) {
    return "ReferenceError";
  }

  return error instanceof Error ? "Error" : "Unknown";
};
