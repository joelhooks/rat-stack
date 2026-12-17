export const siteCartridges = [
  {
    name: "code-mode",
    messageId: "codeModeSeam",
    seam: "apps/site/src/code-mode.ts",
    specifier: "@rat-stack/code-mode/site",
  },
  {
    name: "events",
    messageId: "eventsSeam",
    seam: "apps/site/src/events.ts",
    specifier: "@rat-stack/events/site",
  },
  {
    name: "flags",
    messageId: "flagsSeam",
    seam: "apps/site/src/flags.ts",
    specifier: "@rat-stack/flags/kv",
  },
] as const;
