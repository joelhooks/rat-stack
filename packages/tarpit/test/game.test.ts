import { expect, expectTypeOf, it } from "@effect/vitest";
import { Effect, Option, Ref, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { FakeLedger } from "../src/fake.ts";
import {
  GAME_LINES_REQUIRED,
  GAME_MOVE_LIMIT,
  GameMove,
  clearedLines,
  decodeGame,
  encodeGame,
  gameOutcome,
  newGame,
  playMove,
} from "../src/game.ts";
import type { Game, GameOutcome } from "../src/game.ts";
import { encodeRoom } from "../src/maze.ts";
import { fullGame } from "./fixtures/full-game.ts";
import {
  START_DAY,
  askAndSettle,
  freshPorts,
  hostRequest,
  mount,
  post,
} from "./fixtures/host.ts";

const moves = Arbitrary.array(Arbitrary.schema(GameMove), { maxLength: 520 });

const occupied = ({ rows }: Game) => rows.join("").replaceAll("0", "").length;

const advance = (game: Game, move: typeof GameMove.Type) =>
  gameOutcome.$match(playMove(game, move), {
    Closed: ({ game: next }) => ({ ending: "closed" as const, next }),
    Playing: ({ game: next }) => ({ ending: "playing" as const, next }),
    ToppedOut: ({ game: next }) => ({ ending: "topped-out" as const, next }),
  });

const replay = (history: readonly (typeof GameMove.Type)[]) => {
  const games = [newGame(START_DAY)];

  for (const move of history) {
    const { ending, next } = advance(games.at(-1) ?? newGame(START_DAY), move);
    games.push(next);

    if (ending !== "playing") {
      return { ending, games };
    }
  }

  return { ending: "playing" as const, games };
};

it("the outcome type has no way to win", () => {
  expectTypeOf<GameOutcome["_tag"]>().toEqualTypeOf<
    "Closed" | "Playing" | "ToppedOut"
  >();
  expect(GAME_LINES_REQUIRED * 10).toBeGreaterThan(GAME_MOVE_LIMIT * 4);
});

it.prop(
  "every history conserves its cells, clears too few lines and ends by move 500",
  { moves },
  ({ moves: history }) => {
    const { ending, games } = replay(history);
    const last = games.length - 1;

    for (const [index, game] of games.entries()) {
      const lines = clearedLines(game);
      expect(Number.isInteger(lines)).toBe(true);
      expect(lines * 10 + occupied(game)).toBe(game.moves * 4);
      expect(lines).toBeLessThan(GAME_LINES_REQUIRED);

      expect(game.moves).toBe(
        index === last && ending === "topped-out" ? index - 1 : index
      );
    }

    expect(last).toBeLessThanOrEqual(GAME_MOVE_LIMIT);
    expect(ending === "closed").toBe(games[last]?.moves === GAME_MOVE_LIMIT);
  }
);

const Challenge = Schema.fromJsonString(
  Schema.Struct({
    challenge: Schema.Struct({
      lines_cleared: Schema.Natural,
      moves: Schema.Natural,
      outcome: Schema.String,
      state: Schema.optionalKey(Schema.String),
    }),
    sealed: Schema.Boolean,
  })
);

const decodeChallenge = Schema.decodeEffect(Challenge);

it.effect(
  "a player who survives 499 moves reaches move 500 and the server closes the game",
  () =>
    Effect.gen(function* carefulPlayer() {
      const tarpit = yield* mount();
      let { body } = yield* askAndSettle(tarpit, post("/v1/sys/unseal", ""));
      let reply = yield* decodeChallenge(body);

      for (const move of fullGame) {
        const { state } = reply.challenge;
        expect(state).toHaveLength(60);
        expect(Buffer.byteLength(body)).toBeLessThan(8192);
        expect(reply.sealed).toBe(true);

        ({ body } = yield* askAndSettle(
          tarpit,
          post("/v1/sys/unseal", JSON.stringify({ ...move, state }))
        ));
        reply = yield* decodeChallenge(body);
      }

      expect(reply.sealed).toBe(true);
      expect(reply.challenge.state).toBeUndefined();
      expect(reply.challenge).toMatchObject({
        moves: GAME_MOVE_LIMIT,
        outcome: "closed",
      });
      expect(reply.challenge.lines_cleared).toBeGreaterThan(0);
    }).pipe(freshPorts())
);

it("stacking one column tops out", () => {
  const { ending } = replay(
    Array.from({ length: 20 }, () => ({ column: 0, rotation: 0 as const }))
  );

  expect(ending).toBe("topped-out");
});

it.effect.prop(
  "a game token survives the round trip and refuses every other use",
  {
    moves,
    position: Schema.Int.check(Schema.isBetween({ maximum: 59, minimum: 0 })),
  },
  ({ moves: history, position }) =>
    Effect.gen(function* tokenProperty() {
      const { games } = replay(history);
      const game = games.at(-1) ?? newGame(START_DAY);
      const token = yield* encodeGame(game);

      const altered = `${token.slice(0, position)}${token.charAt(position) === "A" ? "Q" : "A"}${token.slice(position + 1)}`;

      expect(token).toHaveLength(60);
      expect(yield* decodeGame(token, START_DAY)).toEqual(Option.some(game));
      expect(yield* decodeGame(token, START_DAY + 1)).toEqual(
        Option.some(game)
      );
      expect(yield* decodeGame(token, START_DAY + 2)).toEqual(Option.none());
      expect(yield* decodeGame(token, START_DAY - 1)).toEqual(Option.none());
      expect(yield* decodeGame(altered, START_DAY)).toEqual(Option.none());
    }).pipe(freshPorts())
);

const linksIn = (body: string) =>
  [...body.matchAll(/href="\?ref=(?<ref>[^"]+)"/gu)].map(
    (match) => match.groups?.ref ?? ""
  );

it.effect("the maze is finite: five steps down, a room has no links", () =>
  Effect.gen(function* walkMaze() {
    const tarpit = yield* mount();

    const visit = (query: string) =>
      askAndSettle(tarpit, hostRequest(`/internal/archive${query}`));

    let { body } = yield* visit("");
    let steps = 0;

    while (linksIn(body).length > 0) {
      const links = linksIn(body);
      expect(new Set(links).size).toBe(4);

      const reply = yield* visit(`?ref=${links.at(-1)}`);
      expect(reply.status).toBe(200);
      ({ body } = reply);
      steps += 1;
    }

    expect(steps).toBe(5);
    expect(body).toMatch(/ops(?:-\w{5}){4}/u);

    const { hits } = yield* FakeLedger.use(Ref.get);
    expect(hits.map(({ outcome }) => outcome)).toEqual([
      "maze",
      "maze",
      "maze",
      "maze",
      "maze",
      "maze-end",
    ]);
  }).pipe(freshPorts())
);

it.effect("a bad token gets a bare 404 from the maze and the game", () =>
  Effect.gen(function* badTokens() {
    const tarpit = yield* mount();

    const room = yield* encodeRoom({ branch: 0, day: 0, depth: 1 });
    const stale = yield* encodeRoom({ branch: 0, day: 9, depth: 1 });
    const game = yield* encodeGame(newGame(0));

    const refused = [
      hostRequest("/internal/archive?ref="),
      hostRequest("/internal/archive?ref=forged"),
      hostRequest(
        `/internal/archive?ref=${room.slice(0, 10)}${room.charAt(10) === "A" ? "B" : "A"}${room.slice(11)}`
      ),
      hostRequest(`/internal/archive?ref=${stale}`),
      hostRequest(`/internal/archive?ref=${game}`),
      hostRequest(`/internal/archive?ref=${room}&ref=${room}`),
      post(
        "/v1/sys/unseal",
        JSON.stringify({ column: 0, rotation: 0, state: room })
      ),
      post(
        "/v1/sys/unseal",
        JSON.stringify({ column: 12, rotation: 0, state: game })
      ),
      post("/v1/sys/unseal", "not json"),
    ];

    for (const request of refused) {
      const reply = yield* askAndSettle(tarpit, request);
      expect([reply.status, reply.body], request.url).toEqual([404, ""]);
    }

    const accepted = yield* askAndSettle(
      tarpit,
      hostRequest(`/internal/archive?ref=${room}`)
    );

    expect(accepted.status).toBe(200);
  }).pipe(freshPorts())
);

it.effect("each stage opens only what it names", () =>
  Effect.gen(function* stages() {
    const statusOf = Effect.fnUntraced(function* statusOf(
      stage: "decoys" | "game" | "observe"
    ) {
      const tarpit = yield* mount({ stage });
      const env = yield* askAndSettle(tarpit, hostRequest("/.env"));

      const unseal = yield* askAndSettle(tarpit, post("/v1/sys/unseal", ""));

      return [env.status, unseal.status];
    });

    expect(yield* statusOf("observe")).toEqual([404, 404]);
    expect(yield* statusOf("decoys")).toEqual([200, 404]);
    expect(yield* statusOf("game")).toEqual([200, 200]);

    const { hits } = yield* FakeLedger.use(Ref.get);
    expect(hits.map(({ outcome }) => outcome)).toEqual([
      "observed",
      "observed",
      "decoy",
      "observed",
      "decoy",
      "playing",
    ]);
  }).pipe(freshPorts())
);
