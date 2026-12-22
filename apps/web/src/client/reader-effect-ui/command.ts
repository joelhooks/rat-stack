import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { ReaderClipboard } from "./clipboard.js";
import { ReaderMessage } from "./model.js";

export const DetectClipboard = Command.make(
  "reader/DetectClipboard",
  { args: {} },
  () =>
    ReaderClipboard.use(({ available }) => available).pipe(
      Effect.map((available) =>
        ReaderMessage.CompletedDetectClipboard({ available })
      )
    )
);

export const CopyReaderText = Command.make(
  "reader/CopyReaderText",
  { args: { id: Schema.String, text: Schema.String }, mode: "concurrent" },
  ({ id, text }) =>
    ReaderClipboard.use((clipboard) => clipboard.write(text)).pipe(
      Effect.match({
        onFailure: () => ReaderMessage.FailedCopyReaderText({ id }),
        onSuccess: () => ReaderMessage.SucceededCopyReaderText({ id }),
      })
    )
);

export const WaitBeforeCopyReset = Command.make(
  "reader/WaitBeforeCopyReset",
  { args: { id: Schema.String }, mode: "concurrent" },
  ({ id }) =>
    Effect.sleep("2 seconds").pipe(
      Effect.as(ReaderMessage.CompletedWaitBeforeCopyReset({ id }))
    )
);
