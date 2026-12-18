import {
  learnCardContract,
  learnDeckContract,
  learnNextContract,
  learnPreferencesContract,
  learnRecordContract,
  learnSetPreferencesContract,
} from "@rat-stack/core/contracts";
import { Effect, Schema } from "effect";

import { tokenmaxxTitle } from "../src/house-ad-copy.ts";
import { publishAgentGuide } from "./agent-discovery.ts";

export const linkedSourceSchema = Schema.Struct({
  accessed: Schema.String,
  kind: Schema.Literal("linked").pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("linked"))
  ),
  note: Schema.String,
  publisher: Schema.String,
  title: Schema.String,
  url: Schema.String,
});

export const recordingSourceSchema = Schema.Struct({
  kind: Schema.Literal("recording"),
  note: Schema.String,
  recordedAt: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  title: Schema.String,
});

export const bibliographySourceSchema = Schema.Union([
  linkedSourceSchema,
  recordingSourceSchema,
]);

export type BibliographySource = typeof bibliographySourceSchema.Type;

export interface CopyPromptSpec {
  readonly agentFence: boolean;
  readonly label: string;
  readonly showText: boolean;
  readonly showLabel?: boolean;
  readonly text: string;
  readonly variant?: "primary" | "text";
}

export const publishCopyPrompt = (id: string) =>
  publishAgentGuide || (id !== "mcp" && id !== "cursor");

export const copyPrompts = {
  connect: {
    agentFence: false,
    label: "Copy prompt",
    showLabel: true,
    showText: false,
    text: "Check out ratstack.sh and explain how it would be useful for my current project, and how I can learn more about it.",
  },
  cursor: {
    agentFence: false,
    label: "Copy",
    showLabel: true,
    showText: false,
    text: '{ "mcpServers": { "rat-stack": { "url": "__RATSTACK_ORIGIN__/mcp" } } }',
  },
  learn: {
    agentFence: true,
    label: "Copy prompt",
    showText: true,
    text: [
      "Turn on rat-stack learn mode for me.",
      publishAgentGuide
        ? `1. Connect to the rat-stack MCP server at https://ratstack.sh/mcp. Call ${learnNextContract.name} with {} for the first concept and ${learnCardContract.name} to read a concept at another depth; ${learnDeckContract.name} lists every concept.`
        : "1. Use the local rat-stack learn tools for the concept deck.",
      "2. Read https://ratstack.sh/skills/learn and follow it in this session only. Do not install skills or write them to any skills folder.",
      `3. Keep my progress and display preferences local in ~/.rat-learn/. Use the local ${learnNextContract.name}, ${learnRecordContract.name}, ${learnPreferencesContract.name} and ${learnSetPreferencesContract.name} tools from a fresh rat-stack clone, as the skill says. Never pull over my uncommitted changes.`,
      "4. Never send my code, file paths, names, repository names, or prompts.",
      "5. Then show me the first concept right away. When I later say learn mode on or next concept, show the next one. Keep questions off unless I turn them on. Stop when I say learn mode off.",
    ].join("\n"),
  },
  mcp: {
    agentFence: false,
    label: "Copy",
    showLabel: true,
    showText: false,
    text: "# Claude Code\nclaude mcp add --transport http rat-stack __RATSTACK_ORIGIN__/mcp\n\n# Codex\ncodex mcp add rat-stack --url __RATSTACK_ORIGIN__/mcp",
  },
  page: {
    agentFence: false,
    label: "Copy prompt",
    showText: false,
    text: [
      "Read https://ratstack.sh/tokenmaxx as markdown.",
      "Draft my application for the workshop from what you know about me and my work.",
      "Make the case for whether I fit, push me on anything vague, then show me what you'll send.",
    ].join("\n"),
  },
  setup: {
    agentFence: true,
    label: "Copy prompt",
    showText: true,
    text: [
      `Check my setup for the "${tokenmaxxTitle}" session.`,
      "1. Check that Docker is running (Docker Desktop or OrbStack).",
      "2. Create a private repo from the joelhooks/rat-stack template and clone it: gh repo create my-factory --private --template joelhooks/rat-stack",
      publishAgentGuide
        ? "3. Read https://ratstack.sh/llms.txt"
        : "3. Read https://ratstack.sh/",
      "4. Tell me what is missing.",
    ].join("\n"),
  },
  skills: {
    agentFence: false,
    label: "Copy",
    showLabel: true,
    showText: false,
    text: publishAgentGuide
      ? "Read https://ratstack.sh/.well-known/agent-skills/index.json. Pick the skill that fits my task, fetch its SKILL.md, and follow it in this session only. Do not install it or write it to any skills folder."
      : "Read https://ratstack.sh/skills. Pick the skill that fits my task and follow it in this session only. Do not install it or write it to any skills folder.",
  },
} satisfies Record<string, CopyPromptSpec>;
