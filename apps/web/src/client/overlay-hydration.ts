import { Effect } from "effect";

export const awaitPageHydration = (page: Document, rootId: string) =>
  Effect.callback<true>((resume) => {
    const root = page.querySelector<HTMLElement>(`#${rootId}`);

    if (root?.dataset.hydrated === "true") {
      resume(Effect.succeed(true));

      return Effect.void;
    }

    if (root === null) {
      return Effect.void;
    }

    const observer = new MutationObserver(() => {
      if (root.dataset.hydrated === "true") {
        observer.disconnect();
        resume(Effect.succeed(true));
      }
    });

    observer.observe(root, {
      attributeFilter: ["data-hydrated"],
      attributes: true,
    });

    return Effect.sync(() => {
      observer.disconnect();
    });
  });
