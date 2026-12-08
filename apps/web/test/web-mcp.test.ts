import { expect, it } from "@effect/vitest";
import { toToolkit } from "@rat-stack/capability/toolkit";
import {
  toWebMcp,
  webMcpMessages,
  webMcpToolNamePattern,
} from "@rat-stack/capability/web-mcp";
import type { PageTool, WebMcpTool } from "@rat-stack/capability/web-mcp";
import {
  backlinksContract,
  IsoDate,
  learnCardContract,
  mentionsContract,
  neighborsContract,
  readContract,
  tubePageContracts,
} from "@rat-stack/core/contracts";
import {
  capabilities,
  contentCapabilities,
} from "@rat-stack/site/capabilities";
import { nodeContentLayer } from "@rat-stack/site/node-content";
import { Effect, Layer, Option, Result, Schema } from "effect";
import { McpServer } from "effect/ai";

import {
  makeMcpClient,
  serverLayer,
} from "../../../packages/capability/test/mcp-harness.js";
import {
  fenceMessage,
  placeholderValue,
} from "../../../packages/core/test/fixtures/fence-message.js";
import type { SelectedVideo } from "../src/client/tube/effect-ui-model.js";
import { webMcpContracts } from "../src/client/web-mcp-contracts.js";
import {
  learnCardId,
  learnCardPageTool,
  readerPageTools,
  tubeInvokers,
  tubePageTools,
} from "../src/client/web-mcp-page.js";
import {
  readerPageToolList,
  registerReaderTools,
} from "../src/client/web-mcp.js";

const Slug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]{1,12}(?:-[a-z0-9]{1,12}){0,3}$/u)
);

const PagePath = Schema.Union([
  Schema.TemplateLiteral(["/lore/", Slug]),
  Schema.TemplateLiteral(["/systems/", Slug]),
  Schema.TemplateLiteral(["/skills/", Slug]),
  Schema.TemplateLiteral(["/tube/", Slug]),
  Schema.Literals(["/", "/search", "/learn", "/lore", "/news"]),
]);

const globalNames = new Set<string>(webMcpContracts.map(({ name }) => name));

const resolvesToRegisteredContract = (
  tool: PageTool,
  registered: readonly PageTool["contract"][]
) =>
  registered.includes(tool.contract) &&
  webMcpToolNamePattern.test(tool.name) &&
  !globalNames.has(tool.name) &&
  Object.keys(tool.bound).every((field) =>
    Object.hasOwn(tool.contract.input.fields, field)
  );

it.prop(
  "every page tool on any reader path resolves to a registered contract and binds only its input fields",
  { path: PagePath },
  ({ path }) => {
    const tools: readonly PageTool[] = [
      ...readerPageTools(path),
      ...Option.toArray(learnCardId(path)).map((id) =>
        learnCardPageTool(path, id)
      ),
    ];

    expect(
      tools.filter(
        (tool) => !resolvesToRegisteredContract(tool, webMcpContracts)
      )
    ).toEqual([]);
    expect(new Set(tools.map(({ name }) => name)).size).toBe(tools.length);
    expect(
      tubePageTools.every((tool) =>
        resolvesToRegisteredContract(tool, tubePageContracts)
      )
    ).toBe(true);
  }
);

it.prop(
  "every WebMCP projection refusal follows the fence grammar",
  { name: placeholderValue },
  ({ name }) => {
    for (const message of Object.values(webMcpMessages)) {
      expect(fenceMessage(message(name)), message(name)).toBeDefined();
    }
  }
);

const video = (durationSeconds: number): SelectedVideo => ({
  channel: "Strange Loop Conference",
  channelUrl: "https://www.youtube.com/@StrangeLoopConf",
  durationSeconds,
  id: "SxdOUGdseq4",
  published: Schema.decodeSync(IsoDate)("2011-10-20"),
  take: "A take.",
  theme: "systems",
  tier: "S",
  title: "Simple Made Easy",
  url: "https://www.youtube.com/watch?v=SxdOUGdseq4",
});

it.effect.prop(
  "page.seek moves the player only to a time inside the video",
  {
    duration: Schema.Int.check(
      Schema.isBetween({ maximum: 20_000, minimum: 1 })
    ),
    seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 40_000, minimum: 0 })
    ),
  },
  ({ duration, seconds }) =>
    Effect.gen(function* seekInsideVideo() {
      const sought: { readonly id: string; readonly seconds: number }[] = [];

      const invokers = tubeInvokers(video(duration), (detail) => {
        sought.push(detail);
      });

      const result = yield* invokers.seekVideo({ seconds }).pipe(Effect.result);

      expect(Result.isSuccess(result)).toBe(seconds < duration);
      expect(sought).toEqual(
        seconds < duration ? [{ id: "SxdOUGdseq4", seconds }] : []
      );
    })
);

it.effect(
  "a lore page adds page-bound tools and a declarative search form takes the search name",
  () =>
    Effect.gen(function* pageScopedRegistration() {
      const registered = new Map<string, WebMcpTool>();
      const signal = yield* Effect.abortSignal;
      yield* registerReaderTools(
        {
          registerTool(tool) {
            registered.set(tool.name, tool);
          },
        },
        signal,
        {
          declared: ["search", "notAContract"],
          path: "/lore/one-capability-every-surface",
          video: Option.some(video(3699)),
        }
      );

      expect(registered.has("search")).toBe(false);
      expect(registered.has("read")).toBe(true);
      expect(
        [...registered.keys()]
          .filter((name) => name.startsWith("page."))
          .toSorted()
      ).toEqual([
        "page.backlinks",
        "page.learnCard",
        "page.mentions",
        "page.neighbors",
        "page.read",
        "page.seek",
        "page.video",
      ]);
      expect(registered.get("page.neighbors")?.inputSchema.required).toEqual([
        "depth",
      ]);
      expect(registered.get("page.seek")?.annotations.consequentialHint).toBe(
        true
      );

      const details = yield* Effect.promise(() =>
        Promise.resolve(registered.get("page.video")?.execute({}))
      );

      expect(details).toMatchObject({
        durationSeconds: 3699,
        id: "SxdOUGdseq4",
      });
    })
);

it.effect(
  "a learn page registers its card tool without a call and calls only when an agent runs it",
  () =>
    Effect.gen(function* lazyLearnCard() {
      const registered = new Map<string, WebMcpTool>();
      const signal = yield* Effect.abortSignal;
      const calls: string[] = [];

      const count = (name: string) => () =>
        Effect.suspend(() => {
          calls.push(name);

          return Effect.die(new Error(`${name} has no content here.`));
        });

      yield* toWebMcp([
        readContract,
        backlinksContract,
        neighborsContract,
        mentionsContract,
        learnCardContract,
      ]).registerPage(
        {
          registerTool(tool) {
            registered.set(tool.name, tool);
          },
        },
        {
          backlinks: count("backlinks"),
          learnCard: count("learnCard"),
          mentions: count("mentions"),
          neighbors: count("neighbors"),
          read: count("read"),
        },
        readerPageToolList("/systems/learn"),
        { signal }
      );

      expect(registered.has("page.learnCard")).toBe(true);
      expect(calls).toEqual([]);

      const ran = yield* Effect.promise(() =>
        Promise.resolve(
          registered.get("page.learnCard")?.execute({ depth: "line" })
        )
          .then(() => "answered")
          .catch(() => "refused")
      );

      expect(ran).toBe("refused");
      expect(calls).toEqual(["learnCard"]);
    })
);

const projection = toToolkit(contentCapabilities);

const mcp = McpServer.toolkit(projection.toolkit).pipe(
  Layer.provide(projection.layer),
  Layer.provide(nodeContentLayer),
  Layer.provide(serverLayer)
);

it.effect(
  "registers exactly the public content tools with the schemas advertised by MCP",
  () =>
    Effect.gen(function* compareReaderToolCatalog() {
      const registered = new Map<string, WebMcpTool>();
      const signal = yield* Effect.abortSignal;
      yield* registerReaderTools(
        {
          registerTool(tool) {
            registered.set(tool.name, tool);
          },
        },
        signal
      );

      const client = yield* makeMcpClient(mcp);
      const { tools } = yield* client["tools/list"]({});

      const allowedNames = capabilities
        .filter(
          ({ contract }) =>
            contract.annotations.readOnly &&
            !contract.needsApproval &&
            contract.name !== "execute"
        )
        .map(({ contract }) => contract.name)
        .toSorted();

      expect([...registered.keys()].toSorted()).toEqual(allowedNames);
      expect(tools.map((tool) => tool.name).toSorted()).toEqual(allowedNames);

      for (const tool of tools) {
        expect(registered.get(tool.name)?.inputSchema, tool.name).toEqual(
          tool.inputSchema
        );
        const outputSchema = registered.get(tool.name)?.outputSchema;

        if (tool.outputSchema === undefined) {
          expect(outputSchema?.type, tool.name).not.toBe("object");
        } else {
          expect(outputSchema, tool.name).toEqual(tool.outputSchema);
        }

        expect(
          registered.get(tool.name)?.annotations.consequentialHint,
          tool.name
        ).toBe(false);
      }
    })
);
