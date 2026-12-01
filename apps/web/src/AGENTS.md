# Effect UI

These rules cover `client/`, `features/`, `dev/client/`, and `dev/features/` under `apps/web/src/`. Server and infrastructure modules follow the root `AGENTS.md`.

## Browser code

- Keep props, Model and Messages schema-backed. Props are the document's inputs. The Model owns local state; the server owns durable facts.
- Keep views pure. A view renders the Model and emits Messages. `update` handles the Message and returns the next Model or launches a named Command.
- Define Commands with `Command.Service` and implement them with `Command.make`. Run network, clipboard, time and other I/O there. Return a typed result Message. See `client/docs/command.ts` for RPC over the contract group.
- Use stable keys for lists. Keep native controls when the browser already supplies their behavior. Use `@effect/ui-kit` for focus, keyboard, and ARIA behavior that needs a primitive. Follow the root color and focus rules.
- Keep browser lifecycle in the component. Do not import server modules or XState into browser code. Keep credentials and private data out of props, Models, Messages, and Commands.

## Documents and hydration

`entry.server.ts` dispatches requests. `server/reader-document.ts` emits one head and document from the rendered page, its entry assets, and its handoff. `website.ts` composes `Cloudflare.Website.Vite`. The Vite build calls the same Worker handler to prerender public HTML.

`effect-ui.ts` registers the browser entries and reads their assets from the client manifest. An entry calls `bootEffectUiPage` with the route's hydration effect and root id. The dev-only overlay mounts after adoption. Every entry gets a route in the dev hydration test.

Normal links load a new document. Each document carries its own serialized props and state. Do not replace a mounted component's props to simulate navigation. Test redirect or URL behavior at the route seam.

| Home | Responsibility |
| --- | --- |
| `client/reader-effect-ui/`, `features/reader-effect-ui/` | Reader props, copy commands, and shared chrome |
| `client/docs/`, `features/app.ts` | `/search` model, Commands, and view |
| `client/motion/`, `features/motion/` | Motion demo and its reader slot |
| `client/tube/`, `features/tube/` | Tube reader slot and click-to-play |
| `server/` | Server render, assets and RPC forwarding |

## Prove behavior

Use `@effect/vitest`, Effect UI Story for Messages and Commands, and `HtmlScene` or `ssr` for the real view and hydration. Exercise each state transition through its Message. Use accessible names and roles for controls. Prefer properties for input ranges and histories; plant a plausible bug and verify the test catches it. Use the built page tests for the document head, navigation, asset boundaries, and CSP.

Read the installed UI snapshot before changing framework APIs. Refresh these rules on a snapshot bump. The pinned version and release caveat live in `vendor/README.md`.
