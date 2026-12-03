import { Context, Stream } from "effect";
import { Subscription } from "effect/ui";

import { Message } from "./message.js";

export const DocsLocation = Context.Reference<Stream.Stream<string>>(
  "@rat-stack/web/DocsLocation",
  { defaultValue: () => Stream.never }
);

export const locationChanges = Subscription.make(
  "location",
  Stream.unwrap(DocsLocation).pipe(
    Stream.map((href) => Message.ChangedUrl({ href }))
  )
);
