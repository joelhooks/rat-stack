import { Bytes, Effect, Option, Result } from "effect";
import * as Mac from "effect/crypto/Mac";
import * as Base64Url from "effect/encoding/Base64Url";

import { bitsBytes, bitsNumber, bytesBits, numberBits } from "./bits.ts";
import { signFor } from "./key.ts";

export const MAZE_MAX_DEPTH = 5;

export const MAZE_BRANCHES = 4;

const VERSION = 1;

const VERSION_BITS = 4;

const DAY_BITS = 16;

const DEPTH_BITS = 4;

const BRANCH_BITS = 16;

const STATE_BYTES = 5;

const TAG_BYTES = 16;

export interface MazeRoom {
  readonly branch: number;
  readonly day: number;
  readonly depth: number;
}

export const mazeEntrance = (day: number): MazeRoom => ({
  branch: 0,
  day,
  depth: 0,
});

export const mazeExits = (room: MazeRoom): readonly MazeRoom[] =>
  Array.from(
    { length: room.depth < MAZE_MAX_DEPTH ? MAZE_BRANCHES : 0 },
    (_, index) => ({
      branch: room.branch * MAZE_BRANCHES + index,
      day: room.day,
      depth: room.depth + 1,
    })
  );

export const encodeRoom = Effect.fnUntraced(function* encodeRoom({
  branch,
  day,
  depth,
}: MazeRoom) {
  const state = bitsBytes(
    [
      numberBits(VERSION, VERSION_BITS),
      numberBits(day, DAY_BITS),
      numberBits(depth, DEPTH_BITS),
      numberBits(branch, BRANCH_BITS),
    ].join("")
  );

  const tag = yield* signFor("maze", state);

  return Base64Url.encode(Bytes.concat([state, tag.slice(0, TAG_BYTES)]));
});

export const decodeRoom = Effect.fnUntraced(function* decodeRoom(
  token: string,
  today: number
) {
  const decoded = Base64Url.decode(token);

  if (
    Result.isFailure(decoded) ||
    decoded.success.length !== STATE_BYTES + TAG_BYTES
  ) {
    return Option.none<MazeRoom>();
  }

  const state = decoded.success.slice(0, STATE_BYTES);
  const expected = (yield* signFor("maze", state)).slice(0, TAG_BYTES);

  if (!Mac.timingSafeEqual(expected, decoded.success.slice(STATE_BYTES))) {
    return Option.none<MazeRoom>();
  }

  const bits = bytesBits(state);
  const depthStart = VERSION_BITS + DAY_BITS;
  const day = bitsNumber(bits.slice(VERSION_BITS, depthStart));

  return day === today || day === today - 1
    ? Option.some<MazeRoom>({
        branch: bitsNumber(bits.slice(depthStart + DEPTH_BITS)),
        day,
        depth: bitsNumber(bits.slice(depthStart, depthStart + DEPTH_BITS)),
      })
    : Option.none<MazeRoom>();
});
