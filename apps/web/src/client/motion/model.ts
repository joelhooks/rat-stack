import { Spring, Tween } from "@rat-stack/motion";
import * as Motion from "@rat-stack/motion/foldkit";
import { Schema } from "effect";

import {
  chaseDuration,
  chaseEasing,
  galleryDuration,
  TargetId,
  targetPoint,
} from "./geometry.js";

export {
  galleryDuration,
  stageHeight,
  stageWidth,
  TargetId,
  targetIds,
  targetPoint,
} from "./geometry.js";

export type { TargetIdValue } from "./geometry.js";

export const MotionState = Motion.motionSchema({
  springs: ["chaser"],
  tweens: ["gallery", "tweenX", "tweenY"],
});

export const Model = Schema.Struct({
  motion: MotionState,
  target: TargetId,
});

export type MotionDemoModel = typeof Model.Type;

const centre = targetPoint("centre");

const restingTween = (at: number) =>
  Tween.finish(
    Tween.tween({
      duration: chaseDuration,
      easing: chaseEasing,
      from: at,
      startedAt: Motion.initialClock.now,
      to: at,
    }),
    Motion.initialClock.now
  );

export const initialModel: MotionDemoModel = {
  motion: {
    clock: Motion.initialClock,
    springs: {
      chaser: Spring.spring({
        config: Spring.critical(1.6, { restDelta: 0.01, restSpeed: 0.01 }),
        position: [centre.x, centre.y],
      }),
    },
    tweens: {
      gallery: Motion.startTween(Motion.initialClock, {
        duration: galleryDuration,
        from: 0,
        to: 1,
      }),
      tweenX: restingTween(centre.x),
      tweenY: restingTween(centre.y),
    },
  },
  target: "centre",
};
