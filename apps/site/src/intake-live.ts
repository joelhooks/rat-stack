import type { IntakeAdapter } from "@rat-stack/core/intake";
import { liveIntakeAdapter } from "@rat-stack/intake-live";
import { Option } from "effect";

export const intakeAdapter: Option.Option<IntakeAdapter> =
  Option.some(liveIntakeAdapter);
