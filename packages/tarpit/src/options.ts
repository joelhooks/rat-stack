import type { Effect, Layer } from "effect";

import type { TarpitOptions } from "./tarpit.ts";
import type { DailyVisitorSalt } from "./visitor.ts";

export interface CloudflareTarpitOptions extends TarpitOptions {
  readonly dailyLimit?: number | undefined;
  readonly id?: string | undefined;
  readonly maxUnsettled?: number | undefined;
  readonly onAlarm?:
    | ((day: number, hits: number) => Effect.Effect<void>)
    | undefined;
  readonly purgeCron?: string | undefined;
  readonly visitorSalt?: Layer.Layer<DailyVisitorSalt> | undefined;
}

export interface TarpitWorkerOptions extends Omit<
  CloudflareTarpitOptions,
  "routes"
> {
  readonly main: string;
}

export interface VercelRewriteOptions {
  readonly decoys?: readonly string[] | undefined;
  readonly destination: string;
}
