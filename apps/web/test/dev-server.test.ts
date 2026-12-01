// @effect-diagnostics nodeBuiltinImport:off asyncFunction:off newPromise:off globalTimers:off globalFetch:off -- Black-box test of `vite dev`: it spawns the real dev server and talks HTTP to it, so Node built-ins, Promises, and fetch are the right tools at that boundary.
import { spawn } from "node:child_process";
import path from "node:path";

import { it as effectIt } from "@effect/vitest";
import { Effect, Fiber, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { effectUiEntries } from "../effect-ui.js";

const webRoot = path.resolve(import.meta.dirname, "..");

const vite = path.join(webRoot, "node_modules/.bin/vite");

const server = spawn(vite, ["dev", "--port", "0", "--host", "127.0.0.1"], {
  cwd: webRoot,
  env: { ...process.env, NODE_ENV: "development", NO_COLOR: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});

// oxlint-disable-next-line promise/avoid-new -- A child process's first log line has no library Promise to await.
const origin = new Promise<string>((resolve, reject) => {
  const timer = setTimeout(() => {
    reject(new Error("vite dev did not report a local URL in 30 seconds"));
  }, 30_000);

  server.stdout.setEncoding("utf-8");
  server.stdout.on("data", (chunk: string) => {
    const url = /http:\/\/127\.0\.0\.1:\d+/u.exec(chunk);

    if (url !== null) {
      clearTimeout(timer);
      resolve(url[0]);
    }
  });
  server.on("error", reject);
});

const RpcExit = Schema.fromJsonString(
  Schema.Tuple([
    Schema.Struct({
      exit: Schema.Struct({ _tag: Schema.String, value: Schema.Unknown }),
    }),
  ])
);

const callRpc = async (
  tag: string,
  payload: Schema.JsonObject,
  route = "/rpc"
) => {
  // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- This is the Effect RPC wire message the browser sends; the black-box test writes it by hand on purpose.
  const request = { _tag: "Request", headers: [], id: "1", payload, tag };

  const response = await fetch(`${await origin}${route}`, {
    body: JSON.stringify(request),
    headers: { "content-type": "application/json" },
    method: "POST",
  });

  expect(response.status).toBe(200);

  const [message] = Schema.decodeSync(RpcExit)(await response.text());

  return message.exit;
};

beforeAll(async () => {
  await origin;
}, 40_000);

afterAll(() => {
  server.kill();
});

const FIRST_COMPILE = 30_000;

const loadEntries = import.meta.glob("../src/client/**/*.ts");

const loreEntry = import.meta.glob("../src/client/reader-effect-ui/entry.ts", {
  query: "?dev-overlay-lore",
});

const blockEntry = import.meta.glob("../src/client/reader-effect-ui/entry.ts", {
  query: "?dev-overlay-block",
});

const pages = new Map([
  [effectUiEntries["all-stars-effect-ui"], "/all-stars"],
  [effectUiEntries["directory-effect-ui"], "/directory"],
  [effectUiEntries["docs-effect-ui"], "/search"],
  [effectUiEntries["motion-effect-ui"], "/systems/motion"],
  [effectUiEntries["news-effect-ui"], "/news"],
  [effectUiEntries["reader-effect-ui"], "/"],
  [effectUiEntries["tube-effect-ui"], "/tube"],
]);

const fetchHtml = async (route: string) => {
  const response = await fetch(`${await origin}${route}`, {
    headers: { Accept: "text/html" },
  });

  expect(response.status, route).toBe(200);

  return await response.text();
};

const overlayFollowsHydration = Effect.callback<boolean>((resume) => {
  const observer = new MutationObserver(() => {
    if (document.querySelector("#rat-inspector") !== null) {
      resume(
        Effect.succeed(
          document.querySelector('[data-hydrated="true"]') !== null
        )
      );
    }
  });

  observer.observe(document.body, { childList: true });

  return Effect.sync(() => {
    observer.disconnect();
  });
});

const checkEntry = (entry: string, route: string, loaders = loadEntries) =>
  Effect.scoped(
    Effect.gen(function* exerciseEntry() {
      const load = loaders[`../${entry}`];

      if (load === undefined) {
        throw new Error(`Expected a browser module for ${entry}`);
      }

      const html = yield* Effect.promise(() => fetchHtml(route));
      const page = new DOMParser().parseFromString(html, "text/html");

      expect(
        page.querySelector(`script[src="/${entry}"]`),
        route
      ).not.toBeNull();
      document.body.replaceChildren(
        ...page.body.childNodes,
        ...page.head.querySelectorAll('script[type="application/json"]')
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          window.dispatchEvent(new PageTransitionEvent("pagehide"));
          document.body.replaceChildren();
        })
      );

      const mounted = yield* Effect.forkScoped(overlayFollowsHydration);

      yield* Effect.promise(load);
      expect(yield* Fiber.join(mounted), route).toBe(true);
      expect(document.querySelectorAll("#rat-inspector"), route).toHaveLength(
        1
      );
    })
  );

describe("vite dev", () => {
  effectIt.live(
    "mounts the overlay after every registered page hydrates",
    () =>
      Effect.gen(function* registeredPages() {
        yield* Effect.forEach(Object.values(effectUiEntries), (entry) => {
          const route = pages.get(entry);

          if (route === undefined) {
            throw new Error(`Add a dev hydration fixture for ${entry}`);
          }

          return checkEntry(entry, route);
        });

        const readerEntry = effectUiEntries["reader-effect-ui"];

        yield* checkEntry(readerEntry, "/lore/the-fence", loreEntry);
        yield* checkEntry(readerEntry, "/prompts", blockEntry);
      }),
    FIRST_COMPILE
  );

  it("loads the Vite reload client in the SSR document", async () => {
    const base = await origin;
    const page = await fetch(`${base}/lore`);
    expect(await page.text()).toContain('src="/@vite/client"');

    const client = await fetch(`${base}/@vite/client`);
    expect(client.status).toBe(200);
    expect(client.headers.get("Content-Type")).toContain("javascript");
  });

  it("serves the Effect UI search page with or without a trailing slash", async () => {
    const base = await origin;

    await Promise.all(
      ["/search", "/search/"].map(async (route) => {
        const response = await fetch(`${base}${route}?q=cartridges`);

        expect(response.status).toBe(200);
        expect(await response.text()).toContain('id="docs-effect-ui"');
      })
    );
  });

  it(
    "answers search and read over /rpc in process",
    async () => {
      const search = await callRpc("search", { limit: 1, query: "capability" });

      const found = Schema.decodeUnknownSync(
        Schema.Struct({
          matches: Schema.Array(Schema.Struct({ id: Schema.String })),
        })
      )(search.value);

      const [first] = found.matches;

      expect(search._tag).toBe("Success");
      expect(first).toBeDefined();

      const read = await callRpc("read", { id: first?.id ?? "" });

      expect(read._tag).toBe("Success");
      expect(read.value).toMatchObject({ id: first?.id });
    },
    FIRST_COMPILE
  );

  it(
    "records /rpc calls for the devtools at /__rat/rpc",
    async () => {
      await callRpc("search", { limit: 1, query: "machine" });

      const calls = await callRpc(
        "rat_list_calls",
        { capability: "search" },
        "/__rat/rpc"
      );

      const listed = Schema.decodeUnknownSync(
        Schema.Struct({ matched: Schema.Int })
      )(calls.value);

      expect(calls._tag).toBe("Success");
      expect(listed.matched).toBeGreaterThan(0);
    },
    FIRST_COMPILE
  );
});
