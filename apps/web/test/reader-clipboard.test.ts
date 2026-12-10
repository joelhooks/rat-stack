import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Arbitrary, Context, Effect, Layer, Schema } from "effect";
import { Story } from "effect/ui/testing";

import { readerHomeFlags } from "../../site/scripts/reader-home-flags.ts";
import { compileLegacyReaderPage } from "../scripts/reader-effect-ui-legacy.js";
import {
  CopyReaderText,
  DetectClipboard,
  WaitBeforeCopyReset,
} from "../src/client/reader-effect-ui/command.js";
import { ReaderPage } from "../src/client/reader-effect-ui/component.js";
import { ReaderMessage } from "../src/client/reader-effect-ui/model.js";
import type { ReaderPageProps } from "../src/client/reader-effect-ui/model.js";
import { ReaderFlags } from "../src/client/reader/model.js";
import { readerProps } from "../src/server/reader-effect-ui-props.js";

class ClipboardPage extends Context.Service<
  ClipboardPage,
  { readonly props: ReaderPageProps }
>()("@rat-stack/web/test/reader-clipboard.test/ClipboardPage") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* prepareClipboardPage() {
      const flags = yield* Effect.flatMap(
        readerHomeFlags("https://ratstack.sh"),
        Schema.decodeUnknownEffect(ReaderFlags)
      );

      if (flags.copyPrompts.length === 0) {
        return yield* Effect.die(
          new Error("Prepared home has no copy prompts")
        );
      }

      const page = yield* compileLegacyReaderPage(flags);

      return { props: readerProps(page) };
    })
  ).pipe(Layer.provideMerge(NodeServices.layer));
}

const histories = Arbitrary.schema(
  Schema.Array(
    Schema.Struct({
      action: Schema.Literals([
        "ready",
        "unavailable",
        "request",
        "succeed",
        "fail",
        "expire",
      ]),
      target: Schema.Int.check(Schema.isBetween({ maximum: 8, minimum: 0 })),
    })
  ).check(Schema.isMaxLength(60))
);

const expectedCopyStatus = (
  id: string,
  pending: ReadonlySet<string>,
  copied: ReadonlySet<string>,
  failed: ReadonlySet<string>
) => {
  if (pending.has(id)) {
    return "copying";
  }

  if (copied.has(id)) {
    return "copied";
  }

  if (failed.has(id)) {
    return "failed";
  }

  return null;
};

const settleClipboard = ({
  copied,
  pending,
  props,
  story,
}: {
  readonly copied: ReadonlySet<string>;
  readonly pending: ReadonlySet<string>;
  readonly props: ReaderPageProps;
  readonly story: Story.Steps<typeof ReaderPage>;
}) => {
  story.resolve(
    DetectClipboard,
    ReaderMessage.CompletedDetectClipboard({ available: false })
  );

  for (const { id, text } of props.copyPrompts) {
    if (pending.has(id)) {
      story.resolve(
        CopyReaderText.make({ id, text }),
        ReaderMessage.FailedCopyReaderText({ id })
      );
    }

    if (copied.has(id)) {
      story.resolve(
        WaitBeforeCopyReset.make({ id }),
        ReaderMessage.CompletedWaitBeforeCopyReset({ id })
      );
    }
  }

  story.expectNone();
};

it.layer(ClipboardPage.layer)((test) => {
  test.effect.prop(
    "clipboard work belongs to known prompts and only pending writes can complete",
    { history: histories },
    ({ history }) =>
      Effect.gen(function* clipboardHistory() {
        const { props } = yield* ClipboardPage;
        const known = new Set(props.copyPrompts.map((prompt) => prompt.id));
        const pending = new Set<string>();
        const copied = new Set<string>();
        const failed = new Set<string>();
        let access: "unknown" | "available" | "unavailable" = "unknown";

        const story = yield* Story.make(ReaderPage, props);

        story.keepPending(DetectClipboard);

        for (const step of history) {
          const { id, text } = props.copyPrompts[step.target] ?? {
            id: `unknown-${step.target}`,
            text: "",
          };

          const write = CopyReaderText.make({ id, text });
          const reset = WaitBeforeCopyReset.make({ id });

          switch (step.action) {
            case "ready": {
              access = "available";
              story.send(
                ReaderMessage.CompletedDetectClipboard({ available: true })
              );
              break;
            }

            case "unavailable": {
              access = "unavailable";
              story.send(
                ReaderMessage.CompletedDetectClipboard({ available: false })
              );
              break;
            }

            case "request": {
              story.send(ReaderMessage.ClickedCopy({ id }));

              if (
                known.has(id) &&
                access === "available" &&
                !pending.has(id) &&
                !copied.has(id)
              ) {
                pending.add(id);
                failed.delete(id);
                story.keepPending(write);
              }

              break;
            }

            case "succeed": {
              const message = ReaderMessage.SucceededCopyReaderText({ id });

              if (pending.delete(id)) {
                copied.add(id);
                story.resolve(write, message).keepPending(reset);
              } else {
                story.send(message);
              }

              break;
            }

            case "fail": {
              const message = ReaderMessage.FailedCopyReaderText({ id });

              if (pending.delete(id)) {
                failed.add(id);
                story.resolve(write, message);
              } else {
                story.send(message);
              }

              break;
            }

            case "expire": {
              const message = ReaderMessage.CompletedWaitBeforeCopyReset({
                id,
              });

              if (copied.delete(id)) {
                story.resolve(reset, message);
              } else {
                story.send(message);
              }

              break;
            }

            default: {
              const unexpected: never = step.action;
              throw new Error(
                `Unexpected clipboard action: ${String(unexpected)}`
              );
            }
          }

          expect(story.model.clipboard).toBe(access);
          expect(
            Object.keys(story.model.copyStatuses).every((key) => known.has(key))
          ).toBe(true);

          for (const { id: promptId } of props.copyPrompts) {
            expect(story.model.copyStatuses[promptId] ?? null).toBe(
              expectedCopyStatus(promptId, pending, copied, failed)
            );
          }
        }

        settleClipboard({ copied, pending, props, story });
      }),
    { arbitrary: { runs: 100 } }
  );
});
