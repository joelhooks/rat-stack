import type {
  WebMcpContext,
  WebMcpRegistrationFailed,
} from "@rat-stack/capability/web-mcp";
import { Deferred, Effect } from "effect";
import type { Schema } from "effect";

import { moduleLoadFailed } from "../module-load.js";
import type { ModuleLoadFailed } from "../module-load.js";
import type { ReaderPageFacts } from "./web-mcp-page.js";

declare global {
  interface Document {
    readonly modelContext?: WebMcpContext;
  }

  interface Navigator {
    readonly modelContext?: WebMcpContext;
  }

  interface SubmitEvent {
    readonly agentInvoked?: boolean;
    readonly respondWith?: (response: Promise<unknown>) => void;
  }
}

export type AgentFormAnswer = (
  name: string,
  input: Schema.JsonObject
) => Effect.Effect<Schema.Json, Error>;

const formFields = (form: HTMLFormElement): Schema.JsonObject =>
  Object.fromEntries(
    [...new FormData(form)].flatMap(([field, value]) =>
      value instanceof File ? [] : [[field, value]]
    )
  );

export const answerAgentForms = (
  page: Document,
  answer: Effect.Effect<AgentFormAnswer>,
  signal: AbortSignal
) => {
  page.addEventListener(
    "submit",
    (event) => {
      const form = event.target;

      const name =
        form instanceof HTMLFormElement ? form.getAttribute("toolname") : null;

      if (
        event.agentInvoked !== true ||
        event.respondWith === undefined ||
        !(form instanceof HTMLFormElement) ||
        name === null
      ) {
        return;
      }

      const fields = formFields(form);

      event.preventDefault();
      event.respondWith(
        Effect.runPromise(
          answer.pipe(Effect.flatMap((respond) => respond(name, fields))),
          { signal }
        )
      );
    },
    { capture: true, signal }
  );
};

export const supportsDeclarativeTools = (scope: {
  readonly SubmitEvent?: { readonly prototype: object };
}) =>
  scope.SubmitEvent !== undefined &&
  "agentInvoked" in scope.SubmitEvent.prototype;

export const installReaderTools = () => {
  const context = document.modelContext ?? navigator.modelContext;

  if (context === undefined) {
    return;
  }

  const declarative = supportsDeclarativeTools(globalThis);
  const facts = Deferred.makeUnsafe<ReaderPageFacts>();

  const enter = () => {
    const controller = new AbortController();
    const { signal } = controller;
    const answerer = Deferred.makeUnsafe<AgentFormAnswer>();

    window.addEventListener(
      "pagehide",
      (event) => {
        controller.abort();

        if (event.persisted) {
          window.addEventListener("pageshow", enter, { once: true });
        }
      },
      { once: true }
    );

    if (declarative) {
      answerAgentForms(document, Deferred.await(answerer), signal);
    }

    const onRegistrationError = (
      error: ModuleLoadFailed | WebMcpRegistrationFailed
    ) =>
      Effect.logWarning("WebMCP tools could not register.", error).pipe(
        Effect.andThen(
          Effect.sync(() => {
            controller.abort();
          })
        )
      );

    Effect.runFork(
      Effect.all(
        [
          Effect.tryPromise({
            catch: moduleLoadFailed("web-mcp"),
            try: () => import("./web-mcp.js"),
          }).pipe(
            Effect.flatMap(({ dispatchSeek, pageFacts, registerReaderTools }) =>
              Effect.gen(function* registerOnce() {
                if (!(yield* Deferred.isDone(facts))) {
                  const read = pageFacts(document);

                  Deferred.doneUnsafe(
                    facts,
                    Effect.succeed(
                      declarative ? read : { ...read, declared: [] }
                    )
                  );
                }

                return yield* registerReaderTools(
                  context,
                  signal,
                  yield* Deferred.await(facts),
                  {
                    answerForms: (answer) => {
                      Deferred.doneUnsafe(answerer, Effect.succeed(answer));
                    },
                    seek: dispatchSeek(document),
                  }
                );
              })
            )
          ),
          Effect.tryPromise({
            catch: moduleLoadFailed("web-mcp-suggestions"),
            try: () => import("./web-mcp-suggestions.js"),
          }).pipe(
            Effect.flatMap(({ registerSuggestionTools }) =>
              registerSuggestionTools(context, signal, window.location.origin)
            )
          ),
        ],
        { concurrency: "unbounded", discard: true }
      ).pipe(
        Effect.andThen(Effect.never),
        Effect.scoped,
        Effect.tapError(onRegistrationError),
        Effect.ignore
      ),
      { signal }
    );
  };

  enter();
};
