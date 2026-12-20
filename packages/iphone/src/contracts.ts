import type { AuthorizationSpec } from "@rat-stack/capability/authorize";
import { defineContract } from "@rat-stack/capability/contract";

import {
  App,
  Elements,
  Jpeg,
  ReadFailure,
  ReadInput,
  ScreenshotInput,
} from "./driver.js";

export const iphoneReadAuthorization = {
  action: "iphone.read",
  policyClass: "invoke",
  surfaces: ["mcp", "code-mode"],
} as const satisfies AuthorizationSpec;

const shared = {
  annotations: { readOnly: true },
  authorization: iphoneReadAuthorization,
  failure: ReadFailure,
};

export const iphoneScreenshotContract = defineContract("iphone_screenshot", {
  ...shared,
  description:
    "Read a verified screenshot of the phone, optionally cropped. Defaults to leaving a locked phone alone.",
  input: ScreenshotInput,
  output: Jpeg,
});

export const iphoneAccessibilityTreeContract = defineContract(
  "iphone_accessibility_tree",
  {
    ...shared,
    description:
      "Read visible accessibility elements with private content and verification codes removed.",
    input: ReadInput,
    output: Elements,
  }
);

export const iphoneCurrentAppContract = defineContract("iphone_current_app", {
  ...shared,
  description:
    "Read the foreground app identity if it can be disclosed to this session.",
  input: ReadInput,
  output: App,
});
