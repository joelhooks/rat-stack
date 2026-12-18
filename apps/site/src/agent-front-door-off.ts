import type * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Layer, Option } from "effect";

import type { MischiefRouteOptions } from "./app.js";

export const agentRoutes = (_options: MischiefRouteOptions) => Layer.empty;

export const protectAgents = (_options: MischiefRouteOptions) => Layer.empty;

export const discoveryPaths: readonly string[] = [];

export const executorSkillsIndexPath = "";

export const agentLimitIds = (_stage: string, _blockStart: number) => ({});

export const declareAgentLimits = (_ids: Readonly<Record<string, number>>) =>
  Effect.void;

export const bindLegacyMcp = Effect.succeedNone.pipe(
  Effect.map(Option.getOrUndefined)
);

export const dnsAid = (
  _zone: Effect.Success<ReturnType<typeof Cloudflare.Zone.Zone>>
) => Effect.void;

export interface WebBotAuthOptions {
  readonly enabled: boolean;
  readonly privateJwk?: string | undefined;
}

export const webBotSettings = Effect.succeed({ enabled: false });
