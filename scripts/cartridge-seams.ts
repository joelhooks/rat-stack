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
    name: "workshop",
    messageId: "workshopSeam",
    seam: "apps/site/src/workshop.ts",
    extraSeams: [],
    specifier: "@rat-stack/workshop/cloudflare",
  },
] as const;

export const cartridgeDirectory = (name: string) =>
  name === "catalog" ? "apps/catalog" : `packages/${name}`;

export const cartridgePackage = (name: string) =>
  name === "catalog" ? "@rat-stack/catalog-server" : `@rat-stack/${name}`;
