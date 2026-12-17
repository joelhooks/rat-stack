export const siteCartridges = [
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
