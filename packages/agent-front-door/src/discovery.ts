import type { SkillBundle } from "@rat-stack/capability/skill-bundle";
import { Effect, Layer, Option } from "effect";
import type { Schema } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { a2aError, decodeA2aRequest, handleA2aRequest } from "./a2a.js";
import { executorSkillRoutes } from "./executor-skills.js";
import { json, markdown } from "./response.js";

export const discoveryPaths: readonly string[] = [
  "/auth.md",
  "/llms.txt",
  "/llms-full.txt",
  "/openapi.json",
  "/.well-known/agent-card.json",
  "/.well-known/agent.json",
  "/.well-known/agent-skills/index.json",
  "/.well-known/ai-catalog.json",
  "/.well-known/api-catalog",
  "/.well-known/mcp.json",
] as const;

type Card = (origin: string) => Schema.Json;

export const discoveryRoutes = <E, R, AnswerError, AnswerServices>(options: {
  readonly origin: string;
  readonly guide: (origin: string) => Effect.Effect<string, E, R>;
  readonly fullText: (origin: string) => Effect.Effect<string, E, R>;
  readonly authMarkdown: string;
  readonly skills: Effect.Effect<typeof SkillBundle.Type, E>;
  readonly skillsIndex: Effect.Effect<Schema.Json, E>;
  readonly skill: (path: string) => Effect.Effect<Option.Option<string>, E>;
  readonly ardManifest: Card;
  readonly a2aAgentCard: Card;
  readonly apiCatalog: Card;
  readonly mcpServerCard: Card;
  readonly answerQuestion: (
    question: string
  ) => Effect.Effect<string, AnswerError, AnswerServices>;
}) => {
  const {
    ardManifest,
    a2aAgentCard,
    apiCatalog,
    mcpServerCard,
    answerQuestion,
  } = options;

  const originOf = (request: { readonly url: string }) =>
    new URL(request.url, options.origin).origin;

  return Layer.mergeAll(
    HttpRouter.add("GET", "/llms.txt", (request) =>
      options.guide(originOf(request)).pipe(Effect.map(markdown))
    ),
    HttpRouter.add("GET", "/llms-full.txt", (request) =>
      options.fullText(originOf(request)).pipe(Effect.map(markdown))
    ),
    HttpRouter.add("GET", "/auth.md", markdown(options.authMarkdown)),
    HttpRouter.add(
      "GET",
      "/.well-known/agent-skills/index.json",
      options.skillsIndex.pipe(Effect.map((index) => json(index)))
    ),
    executorSkillRoutes(options.skills),
    HttpRouter.add("GET", "/.well-known/ai-catalog.json", (request) =>
      Effect.succeed(json(ardManifest(originOf(request))))
    ),
    ...(
      ["/.well-known/agent-card.json", "/.well-known/agent.json"] as const
    ).map((path) =>
      HttpRouter.add("GET", path, (request) =>
        Effect.succeed(
          json(a2aAgentCard(originOf(request)), "application/a2a+json")
        )
      )
    ),
    HttpRouter.add("POST", "/a2a", (request) =>
      request.json.pipe(
        Effect.flatMap(decodeA2aRequest),
        Effect.flatMap((input) => handleA2aRequest(input, answerQuestion)),
        Effect.map((response) => json(response, "application/a2a+json")),
        Effect.orElseSucceed(() =>
          json(a2aError(-32_600, "Invalid Request"), "application/a2a+json")
        )
      )
    ),
    HttpRouter.add("GET", "/.well-known/api-catalog", (request) =>
      Effect.succeed(
        json(apiCatalog(originOf(request)), "application/linkset+json")
      )
    ),
    HttpRouter.add("GET", "/.well-known/mcp.json", (request) =>
      Effect.succeed(json(mcpServerCard(originOf(request))))
    ),

    HttpRouter.add(
      "GET",
      "/.well-known/agent-skills/:name/SKILL.md",
      (request) =>
        options
          .skill(new URL(request.url, options.origin).pathname)
          .pipe(
            Effect.map((text) =>
              Option.isNone(text)
                ? HttpServerResponse.text("Not found.\n", { status: 404 })
                : markdown(text.value)
            )
          )
    )
  );
};
