import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import {
  advance,
  initialClock,
  isAnimating,
  Message,
  motionSchema,
  motionSubscriptions,
  retargetSpring,
  retargetTween,
  startTween,
} from "../src/effect-ui.js";
import { Spring, Tween } from "../src/index.js";
import { between, coordinate } from "./arbitraries.js";

const State = motionSchema({ springs: ["dot"], tweens: ["fade"] });

const demoMotion = (target: number): typeof State.Type => ({
  clock: initialClock,
  springs: {
    dot: Spring.spring({
      config: Spring.critical(2),
      position: [0, 0],
      target: [target, -target],
    }),
  },
  tweens: {
    fade: startTween(initialClock, { duration: 400, from: 0, to: target }),
  },
});

it.effect.prop(
  "schema-encoded frame messages advance the saved clock by exactly each clamped delta",
  {
    deltas: Arbitrary.array(between(-100, 400), { maxLength: 32 }),
    target: coordinate,
  },
  ({ deltas, target }) =>
    Effect.gen(function* frameHistory() {
      let motion = demoMotion(target);
      let expectedTime = 0;

      for (const elapsed of deltas) {
        const frame = Message.TickedFrame({ elapsed });

        const command = yield* Schema.decodeEffect(Message)(
          yield* Schema.encodeEffect(Message)(frame)
        );

        motion = advance(motion, command);
        expectedTime += Math.min(Spring.MAX_STEP_MS, Math.max(elapsed, 0));
        expect(motion.clock.now).toBe(expectedTime);
      }

      const restored = yield* Schema.decodeEffect(State)(
        yield* Schema.encodeEffect(State)(motion)
      );

      expect(restored).toStrictEqual(motion);
      expect(Tween.sample(restored.tweens.fade, restored.clock.now)).toBe(
        Tween.sample(motion.tweens.fade, expectedTime)
      );
    })
);

it.prop(
  "reducing motion and retargeting lands on the requested coordinates without another frame",
  { elapsed: between(1, 400), from: coordinate, to: coordinate },
  ({ elapsed, from, to }) => {
    const moving = advance(demoMotion(from), Message.TickedFrame({ elapsed }));

    const reduced = advance(
      moving,
      Message.ChangedReducedMotion({ isReducedMotion: true })
    );

    expect(reduced.clock.now).toBe(moving.clock.now);
    expect(isAnimating(reduced)).toBe(false);
    const tween = retargetTween(reduced.clock, reduced.tweens.fade, to);

    const spring = retargetSpring(reduced.clock, reduced.springs.dot, [
      to,
      -to,
    ]);

    const started = startTween(reduced.clock, { duration: 400, from, to });

    expect(Tween.isDone(started, reduced.clock.now)).toBe(true);
    expect(Tween.sample(started, reduced.clock.now)).toBe(to);
    expect(Tween.sample(tween, reduced.clock.now)).toBe(to);
    expect(spring.position).toStrictEqual([to, -to]);
    expect(Spring.isSettled(spring)).toBe(true);
  }
);

it.prop(
  "non-positive deltas leave the moving spring and clock unchanged",
  { elapsed: between(-400, 0), target: between(1, 300) },
  ({ elapsed, target }) => {
    const moving = advance(
      demoMotion(target),
      Message.TickedFrame({ elapsed: 50.5 })
    );

    for (const delta of [0, elapsed]) {
      expect(
        advance(moving, Message.TickedFrame({ elapsed: delta }))
      ).toStrictEqual(moving);
    }
  }
);

const advanceFrames = (initial: typeof State.Type, count: number) => {
  const frame = Message.TickedFrame({ elapsed: 100 });
  let motion = initial;

  for (let index = 0; index < count; index += 1) {
    motion = advance(motion, frame);
  }

  return motion;
};

it.prop(
  "frames keep running after the tween ends, then stop when the last spring settles",
  { target: between(100, 300) },
  ({ target }) => {
    const afterTween = advanceFrames(demoMotion(target), 4);

    expect(Tween.isDone(afterTween.tweens.fade, afterTween.clock.now)).toBe(
      true
    );
    expect(Spring.isSettled(afterTween.springs.dot)).toBe(false);
    expect(
      motionSubscriptions(afterTween, (message) => message).filter(Boolean)
    ).toHaveLength(2);

    const settled = advanceFrames(afterTween, 30);

    expect(Spring.isSettled(settled.springs.dot)).toBe(true);
    expect(
      motionSubscriptions(settled, (message) => message).filter(Boolean)
    ).toHaveLength(1);
  }
);
