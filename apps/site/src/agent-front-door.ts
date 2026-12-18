import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  apiRefusalMessage as refusalMessage,
  discoveryRoutes,
  httpSurface,
  lazyMcpRoutes,
  requestProtection,
  webBotAuthRoutes,
} from "@rat-stack/agent-front-door";
import {
  declareDnsAid,
  defineLegacyMcp,
} from "@rat-stack/agent-front-door/cloudflare";
import type { RequirementsOf } from "@rat-stack/capability/contract";
import { measureGuide, toGuide } from "@rat-stack/capability/guide";
import type { Sandbox } from "@rat-stack/capability/sandbox";
import { Flags } from "@rat-stack/core/flags";
import { Effect, Layer, Option } from "effect";

import { answerQuestion } from "./a2a.js";
import { llmsText } from "./agent-router.js";
import type { MischiefRouteOptions } from "./app.js";
import {
  authenticatedCapabilities,
  capabilities,
  contentCapabilities,
  contentLayerWithFlags,
} from "./capabilities/index.js";
import { siteSandbox } from "./code-mode.js";
import { contentWithOrigin } from "./content-origin.js";
import { cacheCompletedWhen, ContentStore } from "./content-store.js";
import {
  a2aAgentCard,
  agentSkillPath,
  agentSkillsIndex,
  apiCatalog,
  ardManifest,
  authMarkdown,
  mcpServerCard,
  mcpVersionText,
} from "./content.js";
import { flagsLayer, liveFlagsLayer } from "./flags.js";
import { privateMcpTracingLayer } from "./http-privacy.js";
import type { StaticAssets } from "./static-assets.js";
import { workerAssetsLayer } from "./worker-content.js";

export {
  discoveryPaths,
  executorSkillsIndexPath,
  webBotSettings,
  type WebBotAuthOptions,
} from "@rat-stack/agent-front-door";

export {
  agentLimitIds,
  declareAgentLimits,
} from "@rat-stack/agent-front-door/cloudflare";

const origin = "https://ratstack.sh";

export const dnsAid = (zone: Parameters<typeof declareDnsAid>[0]) =>
  declareDnsAid(zone, "ratstack.sh", "rat-stack");

const publicApi = httpSurface(origin, capabilities);

const authenticatedApi = httpSurface(origin, authenticatedCapabilities);

export const apiProjection = publicApi.projection;

export const apiRefusalMessage = (
  error: Parameters<typeof refusalMessage>[0]
) => refusalMessage(error, origin);

const transport = Effect.promise(
  () => import("@rat-stack/agent-front-door/mcp")
);

const surface = Effect.promise(() => import("./mcp-surface.js"));

const loadMcp = Effect.fnUntraced(function* loadMcp(
  mode: "modern" | "legacy",
  feedback: boolean
) {
  const { mcpTransport } = yield* transport;
  const { mcpServices, serverInfo } = yield* surface;

  return mcpServices(feedback).pipe(
    Layer.provide(
      mcpTransport(mode, serverInfo).pipe(Layer.provide(privateMcpTracingLayer))
    )
  );
});

export const mcpLayer = (mode: "modern" | "legacy") =>
  Layer.unwrap(loadMcp(mode, false));

export const legacyMcpRuntime = Effect.fn("legacyMcpRuntime")(
  function* legacyMcpRuntime<R>(
    sandbox: Layer.Layer<Sandbox | StaticAssets, never, R>,
    flags?: Flags["Service"]
  ) {
    const { sessionRuntime } = yield* transport;

    return yield* sessionRuntime(
      mcpLayer("legacy").pipe(
        Layer.provide(
          contentLayerWithFlags(
            flags === undefined ? flagsLayer : Layer.succeed(Flags, flags)
          )
        ),
        Layer.provide(sandbox)
      )
    );
  }
);

export const legacyMcpSandbox = (
  environment: Cloudflare.WorkerEnvironment["Service"]
) => Layer.merge(siteSandbox(environment), workerAssetsLayer);

export const bindLegacyMcp = defineLegacyMcp(
  Effect.gen(function* legacyServices() {
    const environment = yield* Cloudflare.WorkerEnvironment;
    const flags = yield* Flags.pipe(Effect.provide(liveFlagsLayer));

    return yield* legacyMcpRuntime(legacyMcpSandbox(environment), flags);
  })
);

const discovery = Layer.unwrap(
  Effect.gen(function* siteDiscovery() {
    const store = yield* ContentStore;

    const capabilityServices =
      yield* Effect.context<RequirementsOf<typeof contentCapabilities>>();

    const tools = toGuide(capabilities, { prefix: "/api" });

    const codeModeTools = new Set<string>(
      contentCapabilities.map((capability) => capability.contract.name)
    );

    const measuredTools = toGuide(contentCapabilities).filter(
      (entry) => entry.measurable && entry.example !== undefined
    ).length;

    const toolBytes = yield* cacheCompletedWhen(
      measureGuide(contentCapabilities).pipe(
        Effect.provideContext(capabilityServices)
      ),
      (sizes) => sizes.size === measuredTools
    );

    return discoveryRoutes({
      origin,
      answerQuestion,
      ardManifest,
      a2aAgentCard,
      apiCatalog,
      mcpServerCard,
      authMarkdown,
      skills: store.skills,
      skillsIndex: store.catalog.pipe(Effect.map(agentSkillsIndex)),
      skill: (path) =>
        store.catalog.pipe(
          Effect.flatMap((catalog) => {
            const skill = catalog.resources.find(
              (resource) =>
                resource.kind === "skill" &&
                agentSkillPath(resource.name) === path
            );

            return skill === undefined
              ? Effect.succeedNone
              : store
                  .read(skill.id)
                  .pipe(Effect.map((resource) => Option.some(resource.text)));
          })
        ),
      guide: Effect.fnUntraced(function* renderAgentGuide(url: string) {
        const catalog = yield* store.catalog;

        return llmsText(url, catalog, {
          codeModeTools,
          toolBytes: yield* toolBytes,
          tools,
        });
      }),
      fullText: (url) =>
        store.llmsFull.pipe(Effect.map((text) => contentWithOrigin(text, url))),
    });
  })
);

export const agentRoutes = (options: MischiefRouteOptions) =>
  Layer.mergeAll(
    options.feedback === undefined ? publicApi.routes : authenticatedApi.routes,
    lazyMcpRoutes(loadMcp("modern", options.feedback !== undefined)),
    discovery,
    webBotAuthRoutes(
      options.webBotAuth ?? { enabled: false },
      "ratstack-webbot-1"
    )
  );

export const protectAgents = (options: MischiefRouteOptions) =>
  options.rateLimits === undefined && options.legacyMcp === undefined
    ? Layer.empty
    : requestProtection(options, (request) =>
        mcpVersionText(new URL(request.url, origin).origin)
      );
