import type * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect } from "effect";

export const catalogOptions = (
  _environment: Cloudflare.WorkerEnvironment["Service"]
) => ({});

export const catalogStack = (_site: Cloudflare.Worker) => Effect.succeed({});

export const catalogWorkerEntry = undefined;
