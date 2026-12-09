import { toRpcGroup } from "@rat-stack/capability/rpc-group";
import { toWebMcp } from "@rat-stack/capability/web-mcp";
import type { WebMcpContext } from "@rat-stack/capability/web-mcp";
import { tubePageContracts } from "@rat-stack/core/contracts";
import { Effect, Function, Option } from "effect";
import type { Schema } from "effect";
import { RpcClient } from "effect/rpc";

import { readerRpcProtocol } from "./rpc.js";
import type { TubeSeekDetail } from "./tube/effect-ui-model.js";
import { webMcpContracts } from "./web-mcp-contracts.js";
import {
  learnCardId,
  learnCardPageTool,
  noPageFacts,
  readerPageTools,
  tubeInvokers,
  tubePageTools,
} from "./web-mcp-page.js";
import type { ReaderPageFacts } from "./web-mcp-page.js";

export { dispatchSeek, pageFacts } from "./web-mcp-page.js";

const { group } = toRpcGroup(webMcpContracts);

export const readerWebMcp = toWebMcp(webMcpContracts);

export const tubeWebMcp = toWebMcp(tubePageContracts);

const publicNames = new Set<string>(webMcpContracts.map(({ name }) => name));

export type FormAnswer = (
  name: string,
  input: Schema.JsonObject
) => ReturnType<typeof readerWebMcp.answer>;

export interface ReaderToolHooks {
  readonly answerForms: (answer: FormAnswer) => void;
  readonly seek: (detail: typeof TubeSeekDetail.Type) => void;
}

const noHooks: ReaderToolHooks = {
  answerForms: Function.constVoid,
  seek: Function.constVoid,
};

export const readerPageToolList = (path: string) => [
  ...readerPageTools(path),
  ...Option.toArray(learnCardId(path)).map((id) => learnCardPageTool(path, id)),
];

export const registerReaderTools = Effect.fn("registerReaderTools")(
  function* registerReaderTools(
    context: WebMcpContext,
    signal: AbortSignal,
    page: ReaderPageFacts = noPageFacts,
    hooks: ReaderToolHooks = noHooks
  ) {
    const call = yield* RpcClient.make(group).pipe(
      Effect.provide(readerRpcProtocol)
    );

    hooks.answerForms((name, input) =>
      readerWebMcp.answer(call, name, input, signal)
    );

    yield* readerWebMcp.register(context, call, {
      declared: new Set(page.declared.filter((name) => publicNames.has(name))),
      signal,
    });

    yield* readerWebMcp.registerPage(
      context,
      call,
      readerPageToolList(page.path),
      { signal }
    );

    if (Option.isSome(page.video)) {
      yield* tubeWebMcp.registerPage(
        context,
        tubeInvokers(page.video.value, hooks.seek),
        tubePageTools,
        { signal }
      );
    }
  }
);
