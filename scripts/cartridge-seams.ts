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
    name: "swag",
    messageId: "swagSeam",
    seam: "apps/site/src/swag.ts",
    extraSeams: [],
    specifier: "@rat-stack/swag-server/site",
    directory: "apps/swag",
  },
  {
    name: "workshop",
    messageId: "workshopSeam",
    seam: "apps/site/src/workshop.ts",
    extraSeams: [],
    specifier: "@rat-stack/workshop/cloudflare",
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

export const unmountedCartridges = [
  {
    name: "iphone",
    specifier: "@rat-stack/iphone",
    consumers: ["site", "cli"],
  },
  {
    name: "loops",
    specifier: "@rat-stack/loops",
    consumers: ["site", "cli"],
  },
  {
    name: "x",
    specifier: "@rat-stack/x",
    consumers: ["site", "cli"],
  },
] as const;

export const cartridgeDirectory = (name: string) => {
  const entry = siteCartridges.find((item) => item.name === name);

  return entry && "directory" in entry ? entry.directory : `packages/${name}`;
};

export const cartridgePackage = (name: string) => {
  if (name === "catalog") {
    return "@rat-stack/catalog-server";
  }

  if (name === "swag") {
    return "@rat-stack/swag-server";
  }

  return `@rat-stack/${name}`;
};
