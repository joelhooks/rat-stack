import type { AuthorizationSpec } from "@rat-stack/capability/authorize";
import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

import {
  ActFailure,
  ActOptions,
  ActReceipt,
  App,
  Elements,
  HomeInput,
  LaunchAppInput,
  Jpeg,
  PersonLocation,
  PersonLocationInput,
  ReadFailure,
  ReadInput,
  ScreenshotInput,
  SystemAlert,
  TapElementInput,
} from "./driver.js";

export const iphoneReadAuthorization = {
  action: "iphone.read",
  policyClass: "invoke",
  surfaces: ["mcp", "code-mode"],
} as const satisfies AuthorizationSpec;

export const iphoneActAuthorization = {
  ...iphoneReadAuthorization,
  action: "iphone.act",
} as const satisfies AuthorizationSpec;

const act = {
  authorization: iphoneActAuthorization,
  failure: ActFailure,
  output: ActReceipt,
};

export const iphoneLaunchAppContract = defineContract("iphone_launch_app", {
  ...act,
  input: LaunchAppInput,
  description:
    "Launch an app and keep the prior foreground available for restoration.",
});

export const iphoneTapElementContract = defineContract("iphone_tap_element", {
  ...act,
  input: TapElementInput,
  description:
    "Tap exactly one visible element by exact kind and label. Restricted controls are refused.",
});

export const iphonePressButtonContract = defineContract("iphone_press_button", {
  ...act,
  input: HomeInput,
  description: "Press the phone's Home button.",
});

export const iphoneRestoreForegroundContract = defineContract(
  "iphone_restore_foreground",
  {
    ...act,
    input: ActOptions,
    description: "Return to the foreground saved before this session's act.",
  }
);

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

export const iphonePersonLocationContract = defineContract(
  "iphone_person_location",
  {
    ...shared,
    annotations: { readOnly: true, openWorld: true },
    failure: Schema.Union([ReadFailure, SystemAlert]),
    input: PersonLocationInput,
    output: PersonLocation,
    description:
      "Read the served person's verified map location and restore the previous foreground. Set select to true for live freshness and a street-level map; defaults to false.",
  }
);
