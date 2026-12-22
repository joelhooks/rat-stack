# Private Worker observability

The cartridge configures Cloudflare Worker logs and traces. It registers Cloudflare.Telemetry with Alchemy and wraps the per-event tracer to discard attributes, events and links. The Website uses a fresh native tracer per request. Native spans report their name and success or failure. Keep names free of user data.

## Wire a Worker

Use `traceSettings` and `traceObservability(settings)` in Worker props. Traces default to off. Set `TRACES_ENABLED=true` to opt in. `TRACES_HEAD_SAMPLING_RATE` defaults to 0.01 and accepts finite values from 0 through 1. Invocation logs stay disabled even when tracing is enabled. Use `privateObservability` for custom logs only and `silentObservability` for the tail consumer.

Provide `privateTelemetry` during Worker initialization. Import from `@rat-stack/observability/website` to keep Alchemy registration code out of the Website bundle. For a native Website request, provide `privateNativeTracerLayer` only when tracing is enabled. Wrap the handler with `requestIncidents(privatePaths).observeRequestIncidents` and then `observeRequestLog`. Supply exact private pathnames to withhold incident messages. Request logs include method, pathname, status and elapsed milliseconds. Keep secrets out of path segments.

The site owns sensitive paths and mandatory HTTP privacy. Keep `http-privacy.ts`, `outer-http-privacy.ts`, the MCP middleware and the private auth Worker protections active in every configuration. The crash cartridge owns R2 archiving.

## Remove the cartridge

Replace `apps/site/src/observability.ts` with these exports. The site still converts failed requests into safe HTTP responses.

```ts
export {
  logRequestIncident,
  observeRequestLog,
  privateObservability,
  privateTelemetry,
  silentObservability,
  traceObservability,
  traceSettings,
} from "@rat-stack/core/observability-off";
export { privateHttpResponse as observeRequestIncidents } from "./http-privacy.js";
```

Replace `apps/web/src/observability.ts` with these exports.

```ts
export {
  privateNativeTracerLayer,
  traceObservability,
  traceSettings,
} from "@rat-stack/core/observability-off";
```

For a temporary switch with the package installed, use `@rat-stack/observability/off` instead. Both choices ignore tracing configuration, disable invocation logs and skip request logging and incident reporting. Application logs remain enabled. Content error pages still receive opaque IDs.

Remove `@rat-stack/observability` from both app manifests, delete `packages/observability` and run `pnpm install`. Retire the cartridge-specific assertions in `apps/site/test/request-incidents.test.ts`, `apps/site/test/request-log.test.ts` and `apps/web/test/tracing.test.ts`. Keep the HTTP privacy and Worker policy tests. Run `pnpm turbo run check test build --summarize`. The core removal test compiles the site with the recipe above and checks that a planted direct import fails. The site removal suite compiles both apps with both fallbacks, then runs the site and CLI and checks that a failed request leaves no log line or span.
