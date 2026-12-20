import { Context } from "effect";
import type { Effect } from "effect";

import type { MailboxSource } from "./ports.ts";
import type { SourceUnavailable } from "./source-unavailable.ts";

export class MailboxSources extends Context.Service<
  MailboxSources,
  {
    readonly forAccount: (
      account: string
    ) => Effect.Effect<MailboxSource["Service"], SourceUnavailable>;
  }
>()("@rat-stack/mailwatch/mailbox-sources/MailboxSources") {}
