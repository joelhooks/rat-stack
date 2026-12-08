const renewal =
  "Fix: renew the token in the Chrome origin-trials console (https://developer.chrome.com/origintrials/) and replace it in `apps/web/public/assets/webmcp-origin-trial.js`.";

const readConsole =
  "Fix: open the page in Chrome, read the console, and rerun `node scripts/webmcp-probe.ts`.";

export const probeMessages = {
  chromeExited: (chrome: string) =>
    `Chrome exited before opening DevTools. The probe can't drive it. Fix: run \`${chrome} --version\` on the runner.`,
  commandFailed: (method: string, reason: string) =>
    `${method} failed in Chrome: ${reason}. The DevTools protocol refused the probe's command. Fix: update \`scripts/webmcp-probe.ts\` for this Chrome's DevTools protocol.`,
  commandTimedOut: (method: string, seconds: number) =>
    `${method} got no answer from Chrome in ${seconds} seconds. A hung page or browser would stall the probe forever. ${readConsole}`,
  fetchFailed: (url: string, reason: string) =>
    `${url} could not be fetched: ${reason}. The probe needs the live site. Fix: run \`curl -I ${url}\` and check the deploy.`,
  missingTools: (url: string, count: number, missing: readonly string[]) =>
    `${url} lists ${count} tools but is missing ${missing.join(", ")}. Registration broke for that page. Fix: run \`pnpm --filter @rat-stack/web exec vitest run test/web-mcp.test.ts\` and check \`apps/web/src/client/web-mcp.ts\`.`,
  noApi: (url: string) =>
    `${url} has no document.modelContext in Chrome without flags. The origin trial is off, lapsed, or the trial script did not load. ${renewal}`,
  noChrome:
    'No Chrome binary was named. The probe drives stock Chrome. Fix: run `node scripts/webmcp-probe.ts "$(command -v google-chrome)"`.',
  noForm: (url: string) =>
    `${url} has no search form with a toolname. Browser agents get no declarative search tool. Fix: check the form attributes in \`apps/web/src/features/app.ts\`.`,
  noMatches: (url: string, query: string) =>
    `${url} found no matches for "${query}" through its search form. The declarative answer is broken or the index is empty. Fix: check the submit answer in \`apps/web/src/client/web-mcp-boot.ts\`.`,
  noPageTarget:
    "Chrome opened no page target. The probe has nothing to drive. Fix: keep `about:blank` in the launch arguments.",
  noToken: `The live trial script holds no WebMCP token. Chrome can't enable WebMCP without one. ${renewal}`,
  notDeclarative: (url: string) =>
    `${url} answered search without an agent submit on its form. The imperative tool shadowed the declarative one. Fix: check \`supportsDeclarativeTools\` and the \`declared\` set in \`apps/web/src/client/web-mcp-boot.ts\`.`,
  pageThrew: (url: string, detail: string) =>
    `${url} threw while listing WebMCP tools: ${detail}. The page script could not finish. ${readConsole}`,
  socketClosed: (method: string) =>
    `Chrome's DevTools socket closed during ${method}. The probe lost the browser. Fix: run \`google-chrome --version\` on the runner and rerun the workflow.`,
  socketRefused: (socketUrl: string) =>
    `Chrome's DevTools socket refused the probe at ${socketUrl}. The probe can't send commands. Fix: check that Chrome started with \`--remote-debugging-port\`.`,
  tokenExpiring: (days: number) =>
    `The Chrome WebMCP token expires in ${days} days. Chrome stops exposing the tools when it lapses. ${renewal}`,
  wrongOrigin: (tokenOrigin: string, origin: string) =>
    `The WebMCP token is for ${tokenOrigin}, not ${origin}. Chrome ignores a token issued for another origin. ${renewal}`,
};

export const sameOrigin = (left: string, right: string) =>
  URL.canParse(left) &&
  URL.canParse(right) &&
  new URL(left).origin === new URL(right).origin;
