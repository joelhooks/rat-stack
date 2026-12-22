import { Schema } from "effect";

import { CheckerUnavailable } from "./errors/checker-unavailable.js";
import { InvalidSymbolName } from "./errors/invalid-symbol-name.js";
import { PackageNotFound } from "./errors/package-not-found.js";
import { SymbolNotFound } from "./errors/symbol-not-found.js";
import { TargetNotInProject } from "./errors/target-not-in-project.js";
import { TargetOutsideCheckout } from "./errors/target-outside-checkout.js";
import { TargetRequired } from "./errors/target-required.js";
import { UnknownRevision } from "./errors/unknown-revision.js";
import { WarmCheckDisabled } from "./errors/warm-check-disabled.js";

export const CheckFailureSchema = Schema.Union([
  TargetOutsideCheckout,
  TargetNotInProject,
  TargetRequired,
  UnknownRevision,
  CheckerUnavailable,
  WarmCheckDisabled,
]);

export type CheckFailure = typeof CheckFailureSchema.Type;

export const FindFailureSchema = Schema.Union([
  PackageNotFound,
  CheckerUnavailable,
  WarmCheckDisabled,
]);

export type FindFailure = typeof FindFailureSchema.Type;

export const ReadFailureSchema = Schema.Union([
  PackageNotFound,
  InvalidSymbolName,
  SymbolNotFound,
  CheckerUnavailable,
  WarmCheckDisabled,
]);

export type ReadFailure = typeof ReadFailureSchema.Type;
