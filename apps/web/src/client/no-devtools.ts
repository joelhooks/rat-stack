import { Effect } from "effect";

export const installOverlay = () => null;

export const mountDevOverlay = Effect.void;

export const withPageDevTools = <A, E>(
  hydration: Effect.Effect<A, E>,
  _rootId: string
) => hydration;
