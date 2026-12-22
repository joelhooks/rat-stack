import { Effect } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export interface WebDeskFiles {
  readonly script: Effect.Effect<string>;
  readonly styles: Effect.Effect<string>;
}

export const bundledWebDesk: WebDeskFiles = {
  script: Effect.promise(() => import("./client/web-desk/main.ts?worker")).pipe(
    Effect.map(({ default: script }) => script)
  ),
  styles: Effect.promise(() => import("./client/web-desk/desk.css?raw")).pipe(
    Effect.map(({ default: styles }) => styles)
  ),
};

export const deskPolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self' wss:",
  "img-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

const headers = {
  "content-security-policy": deskPolicy,
  "referrer-policy": "no-referrer",
};

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#181825">
<title>Decisions</title>
<link rel="stylesheet" href="/app.css">
<script type="module" src="/app.js"></script>
</head>
<body>
<div id="desk"></div>
<noscript>Turn on JavaScript to see your decisions.</noscript>
</body>
</html>
`;

const file = (contentType: string) => (body: string) =>
  HttpServerResponse.text(body, { contentType, headers });

export const webDeskRoutes = ({ script, styles }: WebDeskFiles) =>
  new Map([
    ["GET /", Effect.succeed(file("text/html; charset=utf-8")(page))],
    [
      "GET /desk",
      Effect.succeed(HttpServerResponse.redirect("/", { status: 302 })),
    ],
    [
      "GET /app.js",
      script.pipe(Effect.map(file("application/javascript; charset=utf-8"))),
    ],
    ["GET /app.css", styles.pipe(Effect.map(file("text/css; charset=utf-8")))],
  ]);
