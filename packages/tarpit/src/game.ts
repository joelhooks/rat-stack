import { Bytes, Data, Effect, Option, Result, Schema } from "effect";
import * as Mac from "effect/crypto/Mac";
import * as Base64Url from "effect/encoding/Base64Url";

import { bitsBytes, bitsNumber, bytesBits, numberBits } from "./bits.ts";
import { signFor } from "./key.ts";

export const GAME_COLUMNS = 10;

export const GAME_ROWS = 20;

export const GAME_MOVE_LIMIT = 500;

export const GAME_LINES_REQUIRED = 201;

const VERSION = 1;

const VERSION_BITS = 4;

const DAY_BITS = 16;

const MOVE_BITS = 9;

const BOARD_BITS = GAME_COLUMNS * GAME_ROWS;

const STATE_BYTES = 29;

const TAG_BYTES = 16;

const EMPTY_ROW = "0".repeat(GAME_COLUMNS);

const FULL_ROW = "1".repeat(GAME_COLUMNS);

export interface Game {
  readonly day: number;
  readonly moves: number;
  readonly rows: readonly string[];
}

export const GameMove = Schema.Struct({
  column: Schema.Int.check(
    Schema.isBetween({ maximum: GAME_COLUMNS - 1, minimum: 0 })
  ),
  rotation: Schema.Literals([0, 1]),
});

export type GameOutcome = Data.TaggedEnum<{
  Closed: { readonly game: Game };
  Playing: { readonly game: Game };
  ToppedOut: { readonly game: Game };
}>;

export const gameOutcome = Data.taggedEnum<GameOutcome>();

interface Placement {
  readonly cells: readonly (readonly [row: number, column: number])[];
  readonly width: number;
}

const flatS: Placement = {
  cells: [
    [0, 1],
    [0, 2],
    [1, 0],
    [1, 1],
  ],
  width: 3,
};

const flatZ: Placement = {
  cells: [
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 2],
  ],
  width: 3,
};

const uprightS: Placement = {
  cells: [
    [0, 0],
    [1, 0],
    [1, 1],
    [2, 1],
  ],
  width: 2,
};

const uprightZ: Placement = {
  cells: [
    [0, 1],
    [1, 0],
    [1, 1],
    [2, 0],
  ],
  width: 2,
};

const pieces = { S: [flatS, uprightS], Z: [flatZ, uprightZ] } as const;

export const pieceFor = (moves: number) => (moves % 2 === 0 ? "S" : "Z");

export const newGame = (day: number): Game => ({
  day,
  moves: 0,
  rows: Array.from({ length: GAME_ROWS }, () => EMPTY_ROW),
});

export const playMove = (
  game: Game,
  move: typeof GameMove.Type
): GameOutcome => {
  const { cells, width } = pieces[pieceFor(game.moves)][move.rotation];
  const left = Math.min(move.column, GAME_COLUMNS - width);

  const fits = (top: number) =>
    cells.every(
      ([row, column]) => game.rows[top + row]?.charAt(left + column) === "0"
    );

  if (!fits(0)) {
    return gameOutcome.ToppedOut({ game });
  }

  let top = 0;

  while (fits(top + 1)) {
    top += 1;
  }

  const filled = new Set(
    cells.map(([row, column]) => (top + row) * GAME_COLUMNS + left + column)
  );

  const remaining = game.rows
    .map((line, row) =>
      Array.from(line, (cell, column) =>
        filled.has(row * GAME_COLUMNS + column) ? "1" : cell
      ).join("")
    )
    .filter((line) => line !== FULL_ROW);

  const next: Game = {
    day: game.day,
    moves: game.moves + 1,
    rows: [
      ...Array.from({ length: GAME_ROWS - remaining.length }, () => EMPTY_ROW),
      ...remaining,
    ],
  };

  return next.moves >= GAME_MOVE_LIMIT
    ? gameOutcome.Closed({ game: next })
    : gameOutcome.Playing({ game: next });
};

export const clearedLines = ({ moves, rows }: Game) => {
  const occupied = rows.join("").replaceAll("0", "").length;

  return (moves * 4 - occupied) / GAME_COLUMNS;
};

export const encodeGame = Effect.fnUntraced(function* encodeGame({
  day,
  moves,
  rows,
}: Game) {
  const state = bitsBytes(
    [
      numberBits(VERSION, VERSION_BITS),
      numberBits(day, DAY_BITS),
      numberBits(moves, MOVE_BITS),
      ...rows,
    ].join("")
  );

  const tag = yield* signFor("game", state);

  return Base64Url.encode(Bytes.concat([state, tag.slice(0, TAG_BYTES)]));
});

export const decodeGame = Effect.fnUntraced(function* decodeGame(
  token: string,
  today: number
) {
  const decoded = Base64Url.decode(token);

  if (
    Result.isFailure(decoded) ||
    decoded.success.length !== STATE_BYTES + TAG_BYTES
  ) {
    return Option.none<Game>();
  }

  const state = decoded.success.slice(0, STATE_BYTES);
  const expected = (yield* signFor("game", state)).slice(0, TAG_BYTES);

  if (!Mac.timingSafeEqual(expected, decoded.success.slice(STATE_BYTES))) {
    return Option.none<Game>();
  }

  const bits = bytesBits(state);
  const board = VERSION_BITS + DAY_BITS + MOVE_BITS;
  const day = bitsNumber(bits.slice(VERSION_BITS, VERSION_BITS + DAY_BITS));

  return day === today || day === today - 1
    ? Option.some<Game>({
        day,
        moves: bitsNumber(bits.slice(VERSION_BITS + DAY_BITS, board)),
        rows: Array.from({ length: BOARD_BITS / GAME_COLUMNS }, (_, row) =>
          bits.slice(
            board + row * GAME_COLUMNS,
            board + (row + 1) * GAME_COLUMNS
          )
        ),
      })
    : Option.none<Game>();
});
