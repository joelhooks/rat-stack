import { Option } from "effect";

import type { IntakeAdapter } from "./intake-adapter.js";

export const intakeAdapter: Option.Option<IntakeAdapter> = Option.none();
