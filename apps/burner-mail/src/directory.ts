import type { Directory } from "@rat-stack/burner-mail";
import { Effect } from "effect";
import * as Digest from "effect/crypto/Digest";

import BurnerMailbox from "./burner-mailbox.ts";
import CallerIndex from "./caller-index.ts";

const encoder = new TextEncoder();

export const openDirectory = Effect.fnUntraced(function* openDirectory(
  domain: string
) {
  const indexes = yield* CallerIndex;
  const boxes = yield* BurnerMailbox;
  const digest = yield* Digest.Digest;

  const directory: Directory = {
    mailbox: Effect.fnUntraced(function* mailbox(id) {
      const hash = yield* digest.digestHex(
        Digest.sha256,
        encoder.encode(`${id}@${domain}`.toLowerCase())
      );

      return boxes.getByName(hash);
    }),
    list: (owner) => indexes.getByName(owner).list(),
    reserve: (owner, id, expiresAt) =>
      indexes.getByName(owner).reserve(id, expiresAt),
  };

  return directory;
});
