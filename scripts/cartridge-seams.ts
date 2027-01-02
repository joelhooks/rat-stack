export const siteCartridges = [
  {
    name: "agent-front-door",
    messageId: "agentFrontDoorSeam",
    seam: "apps/site/src/agent-front-door.ts",
    extraSeams: [],
    specifier: "@rat-stack/agent-front-door",
  },
  {
    name: "catalog",
    messageId: "catalogSeam",
    seam: "apps/site/src/catalog.ts",
    extraSeams: [],
    specifier: "@rat-stack/catalog-server/site",
    directory: "apps/catalog",
    model: "packages/catalog",
  },
  {
    name: "code-mode",
    messageId: "codeModeSeam",
    seam: "apps/site/src/code-mode.ts",
    extraSeams: [],
    specifier: "@rat-stack/code-mode/site",
  },
  {
    name: "crash",
    messageId: "crashSeam",
    seam: "apps/site/src/crash.ts",
    extraSeams: [],
    specifier: "@rat-stack/crash/site",
  },
  {
    name: "events",
    messageId: "eventsSeam",
    seam: "apps/site/src/events.ts",
    extraSeams: [],
    specifier: "@rat-stack/events/site",
  },
  {
    name: "flags",
    messageId: "flagsSeam",
    seam: "apps/site/src/flags.ts",
    extraSeams: [],
    specifier: "@rat-stack/flags/cloudflare",
  },
  {
    name: "intake-live",
    messageId: "intakeLiveSeam",
    seam: "apps/site/src/intake-live.ts",
    extraSeams: [],
    specifier: "@rat-stack/intake-live",
  },
  {
    name: "interest",
    messageId: "interestSeam",
    seam: "apps/site/src/interest.ts",
    extraSeams: [],
    specifier: "@rat-stack/interest",
  },
  {
    name: "learn-feedback",
    messageId: "learnFeedbackSeam",
    seam: "apps/site/src/learn-feedback.ts",
    extraSeams: [],
    specifier: "@rat-stack/learn-feedback",
  },
  {
    name: "observability",
    messageId: "observabilitySeam",
    seam: "apps/site/src/observability.ts",
    extraSeams: ["apps/web/src/observability.ts"],
    specifier: "@rat-stack/observability",
  },
  {
    name: "swag",
    messageId: "swagSeam",
    seam: "apps/site/src/swag.ts",
    extraSeams: [],
    specifier: "@rat-stack/swag-server/site",
    directory: "apps/swag",
  },
  {
    name: "tarpit",
    messageId: "tarpitSeam",
    seam: "apps/site/src/tarpit.ts",
    extraSeams: [],
    specifier: "@rat-stack/tarpit/cloudflare",
  },
  {
    name: "workshop",
    messageId: "workshopSeam",
    seam: "apps/site/src/workshop.ts",
    extraSeams: [],
    specifier: "@rat-stack/workshop/cloudflare",
  },
] as const;

export const infraCartridges = [
  {
    name: "memes",
    messageId: "memesSeam",
    seam: "apps/infra/src/memes.ts",
    extraSeams: [],
    fallback: "apps/infra/src/memes-off.ts",
    specifier: "@rat-stack/memes-server/memes-worker",
    directory: "apps/memes",
    model: "packages/memes",
    resources: [
      "MemeImages",
      "Memes.DomainBackfill",
      "MemesTakedownForwardRule",
      "MemesWorker",
    ],
  },
  {
    name: "turbo-cache",
    messageId: "turboCacheSeam",
    seam: "apps/infra/src/turbo-cache.ts",
    extraSeams: [],
    fallback: "apps/infra/src/turbo-cache-off.ts",
    specifier: "@rat-stack/turbo-cache",
    resources: [
      "TurboCache",
      "TurboCacheFoundation/TurboCacheBucket",
      "TurboCacheFoundation/TurboCacheReaderToken-rat-stack",
      "TurboCacheFoundation/TurboCacheToken-rat-stack",
    ],
  },
] as const;

export const hostCartridges = [
  {
    name: "mailwatch",
    seam: "packages/mailwatch/src/cli.ts",
    fallback: "packages/mailwatch/src/off.ts",
    specifier: "@rat-stack/mailwatch/cli",
  },
  {
    name: "mailwatch-gmail-mirror",
    seam: "packages/mailwatch-gmail-mirror/src/index.ts",
    fallback: "packages/mailwatch/src/off.ts",
    specifier: "@rat-stack/mailwatch-gmail-mirror",
  },
] as const;

export const cliCartridges = [
  {
    name: "warm-check",
    messageId: "warmCheckSeam",
    seam: "apps/cli/src/warm-check.ts",
    extraSeams: [],
    specifier: "@rat-stack/warm-check",
  },
] as const;

export const unmountedCartridges = [
  {
    name: "broadcast-drafts",
    specifier: "@rat-stack/broadcast-drafts",
    dependents: [],
  },
  {
    name: "box-modeling",
    specifier: "@rat-stack/box-modeling",
    dependents: [],
  },
  {
    name: "burner-mail",
    specifier: "@rat-stack/burner-mail",
    dependents: ["apps/burner-mail"],
  },
  {
    name: "burner-mail-server",
    specifier: "@rat-stack/burner-mail-server/stack",
    directory: "apps/burner-mail",
    dependents: [],
  },
  {
    name: "decision",
    specifier: "@rat-stack/decision",
    dependents: ["apps/decision", "packages/decision-domain"],
  },
  {
    name: "decision-domain",
    specifier: "@rat-stack/decision-domain/decision-domain.model",
    dependents: ["apps/decision"],
  },
  {
    name: "decision-server",
    specifier: "@rat-stack/decision-server/stack",
    directory: "apps/decision",
    dependents: [],
  },
  { name: "genai-cost", specifier: "@rat-stack/genai-cost", dependents: [] },
  { name: "iphone", specifier: "@rat-stack/iphone", dependents: [] },
  {
    name: "judge-router",
    specifier: "@rat-stack/judge-router",
    dependents: ["packages/intake-live"],
  },
  { name: "loops", specifier: "@rat-stack/loops", dependents: [] },
  {
    name: "mailwatch",
    specifier: "@rat-stack/mailwatch",
    dependents: ["packages/mailwatch-gmail-mirror"],
  },
  {
    name: "mailwatch-gmail-mirror",
    specifier: "@rat-stack/mailwatch-gmail-mirror",
    dependents: [],
  },
  {
    name: "private-wiki",
    specifier: "@rat-stack/private-wiki",
    dependents: [],
  },
  {
    name: "standards",
    specifier: "@rat-stack/standards",
    dependents: ["apps/steward"],
  },
  {
    name: "steward",
    specifier: "@rat-stack/steward-server/stack",
    directory: "apps/steward",
    dependents: [],
  },
  { name: "tunnel", specifier: "@rat-stack/tunnel", dependents: [] },
  {
    name: "vendor-watch",
    specifier: "@rat-stack/vendor-watch",
    dependents: ["apps/steward"],
  },
  { name: "voice", specifier: "@rat-stack/voice", dependents: [] },
  {
    name: "wiki",
    specifier: "@rat-stack/wiki/Wiki/Wiki.model",
    dependents: [],
  },
  { name: "x", specifier: "@rat-stack/x", dependents: [] },
] as const;

export const foundationCartridges = ["auth", "database", "devtools"] as const;

export const removableCartridges = [
  ...siteCartridges,
  ...infraCartridges,
  ...cliCartridges,
  ...unmountedCartridges,
];

export const cartridgeDirectory = (name: string) => {
  const entry = removableCartridges.find((item) => item.name === name);

  return entry !== undefined && "directory" in entry
    ? entry.directory
    : `packages/${name}`;
};

export const cartridgePackage = (name: string) => {
  const directory = cartridgeDirectory(name);

  return directory.startsWith("apps/")
    ? `@rat-stack/${directory.slice("apps/".length)}-server`
    : `@rat-stack/${name}`;
};
