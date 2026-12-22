import { Effect, Result } from "effect";

import type {
  CloudflareTarpitOptions,
  VercelRewriteOptions,
} from "./options.ts";
import type { Tarpit, TarpitOptions } from "./tarpit.ts";

export const tarpit = (_options: CloudflareTarpitOptions) =>
  Effect.succeed(<App>(app: App) => app);

export const mountTarpit = (_options: TarpitOptions) =>
  Effect.succeed<Tarpit>({ handle: () => Effect.succeedNone });

export const vercelRewrites = (_options: VercelRewriteOptions) =>
  Result.succeed([]);
