import { Story } from "@effect/ui/testing";
import { expect, it } from "@effect/vitest";
import { Tween } from "@rat-stack/motion";
import * as Motion from "@rat-stack/motion/effect-ui";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { MotionDemoMessage } from "../src/client/motion/effect-ui-model.js";
import type { MotionDemoModel } from "../src/client/motion/effect-ui-model.js";
import { MotionDemo } from "../src/client/motion/effect-ui.js";
import { TargetId, targetPoint } from "../src/client/motion/geometry.js";

const step = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("target"), target: TargetId }),
  Schema.Struct({
    elapsed: Schema.Int.check(Schema.isBetween({ maximum: 250, minimum: 0 })),
    kind: Schema.Literal("frame"),
  }),
  Schema.Struct({ kind: Schema.Literal("reduce"), reduced: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("replay") }),
]);

const histories = Arbitrary.schema(
  Schema.Array(step).check(Schema.isMaxLength(40))
);

type Step = typeof step.Type;

const toMessage = (next: Step): typeof MotionDemoMessage.Type => {
  if (next.kind === "target") {
    return MotionDemoMessage.ClickedTarget({ target: next.target });
  }

  if (next.kind === "frame") {
    return MotionDemoMessage.GotMotionMessage({
      message: Motion.Message.TickedFrame({ elapsed: next.elapsed }),
    });
  }

  if (next.kind === "reduce") {
    return MotionDemoMessage.GotMotionMessage({
      message: Motion.Message.ChangedReducedMotion({
        isReducedMotion: next.reduced,
      }),
    });
  }

  return MotionDemoMessage.ClickedReplayCurves();
};

const tweenPosition = (current: MotionDemoModel) => [
  Tween.sample(current.motion.tweens.tweenX, current.motion.clock.now),
  Tween.sample(current.motion.tweens.tweenY, current.motion.clock.now),
];

it.effect.prop(
  "across any history both dots chase the last target, the tween dot never jumps, and reduced motion leaves nothing moving",
  { history: histories },
  ({ history }) =>
    Effect.gen(function* motionHistory() {
      const story = yield* Story.make(MotionDemo, {});

      for (const next of history) {
        const previous = story.model;
        story.send(toMessage(next));
        const current = story.model;

        const point = targetPoint(current.target);

        expect(current.motion.clock.now).toBeGreaterThanOrEqual(
          previous.motion.clock.now
        );
        expect(current.motion.springs.chaser.target).toStrictEqual([
          point.x,
          point.y,
        ]);
        expect([
          current.motion.tweens.tweenX.to,
          current.motion.tweens.tweenY.to,
        ]).toStrictEqual([point.x, point.y]);

        if (next.kind === "target" && !current.motion.clock.reducedMotion) {
          expect(tweenPosition(current)).toStrictEqual(tweenPosition(previous));
        }

        if (current.motion.clock.reducedMotion) {
          expect(Motion.isAnimating(current.motion)).toBe(false);
          expect(current.motion.springs.chaser.position).toStrictEqual([
            point.x,
            point.y,
          ]);
        }
      }
    })
);

it.effect(
  "the page opens with one curve sweep running and both dots resting at the centre",
  () =>
    Effect.gen(function* initialMotion() {
      const story = yield* Story.make(MotionDemo, {});
      const centre = targetPoint("centre");

      expect(Motion.isAnimating(story.model.motion)).toBe(true);
      expect(tweenPosition(story.model)).toStrictEqual([centre.x, centre.y]);
      expect(story.model.motion.springs.chaser.position).toStrictEqual([
        centre.x,
        centre.y,
      ]);
    })
);
