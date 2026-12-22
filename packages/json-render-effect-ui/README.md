# json-render for Rat Stack

`JsonRender.layer` supplies the [0.2.0 renderer](https://edmundmiller.github.io/json-render-effect-ui/docs/) to an Effect UI host. It needs no bindings, secrets, network calls or storage. The host owns the model, messages, commands and subscriptions.

Run `pnpm --filter @rat-stack/json-render-effect-ui test` to try the adapter. The [renderer example](https://github.com/edmundmiller/json-render-effect-ui/blob/4bce38cdd2def22dced7513a21df670a660dbfa4/tests/cartridge.test.ts) shows how to select a row after reordering a list.

## Wire it in

No app mounts this package by default. In a downstream app, move its entry in `scripts/cartridge-seams.ts` from `unmountedCartridges` to your host's removal checks before adding the dependency:

```sh
pnpm --filter @rat-stack/web add '@rat-stack/json-render-effect-ui@workspace:*'
pnpm install
```

Keep the import in one host adapter, for example `apps/web/src/client/json-view.ts`. Resolve the service once when constructing the component and close over it in `view`. This example accepts the text tree below and returns a pure view function:

```ts
import { JsonRender } from "@rat-stack/json-render-effect-ui";
import { Effect, Result, Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

const Message = UiSchema.TaggedEnum({ Reset: {} });

export const makeView = Effect.gen(function* () {
  const json = yield* JsonRender;
  return (h: Html.H<typeof Message.Type>, input: Schema.Json) => {
    const ui = json.rendererFor(Message)(
      { Text: { props: Schema.Struct({ text: Schema.String }) } },
      { Text: ({ text }) => h.p.children([text]) }
    );
    return Result.match(json.renderTree(input, ui), {
      onSuccess: (view) => view,
      onFailure: (error) => h.p.children([error._tag]),
    });
  };
}).pipe(Effect.provide(JsonRender.layer));
```

```json
{
  "root": "note",
  "elements": { "note": { "type": "Text", "props": { "text": "Ready" } } }
}
```

Use your host's message enum instead of the example's `Message`. `renderTree` decodes unknown input with `SpecSchema` before calling `ui.treeResult`. A missing `root` yields `SchemaError`; changing `"Ready"` to `42` yields `InvalidProps`. Exceptions in host views still propagate.

For the [agent guide's team picker](https://edmundmiller.github.io/json-render-effect-ui/agent-guide.md), use `json.rendererFor` and `json.action`. Project only `teams` into `stateModel`. Resolve `$index` against that same projection in `update` and capture the stable ID before async work. `$item` in action params yields a path, not the field value.

For ordered cards use `ui.renderResult` per card. For patches consume `json.specStream(chunks)` in a host command or subscription. Pass each frame's `loading` to the renderer and use `ui.treeResult(frame.spec)` directly. Defer incomplete actions and clear loading on failure. The host cancels the stream.

## Remove the cartridge

If you wired it in, replace `makeView` with a native view wrapped in `Effect.succeed`, keeping its call signature. Drop the cartridge import and provision, then run `pnpm --filter @rat-stack/web remove @rat-stack/json-render-effect-ui`.

Remove `packages/json-render-effect-ui` and its entries in `scripts/cartridge-seams.ts`, the root README and AGENTS.md. Run `pnpm install` and `pnpm turbo run check test build --summarize`. No state needs migration.
