import { Html } from "@effect/ui/html";
import * as Motion from "@rat-stack/motion/effect-ui";

import { view } from "../../features/motion/effect-ui-view.js";
import { initialModel, MotionDemoMessage, Model } from "./effect-ui-model.js";
import type { MotionDemoModel } from "./effect-ui-model.js";
import { galleryDuration, targetPoint } from "./geometry.js";
import type { TargetIdValue } from "./geometry.js";

const chase = (model: MotionDemoModel, target: TargetIdValue) => {
  const { clock, springs, tweens } = model.motion;
  const point = targetPoint(target);

  return {
    ...model.motion,
    springs: {
      chaser: Motion.retargetSpring(clock, springs.chaser, [point.x, point.y]),
    },
    tweens: {
      ...tweens,
      tweenX: Motion.retargetTween(clock, tweens.tweenX, point.x),
      tweenY: Motion.retargetTween(clock, tweens.tweenY, point.y),
    },
  };
};

const replayCurves = (model: MotionDemoModel) => ({
  ...model.motion,
  tweens: {
    ...model.motion.tweens,
    gallery: Motion.startTween(model.motion.clock, {
      duration: galleryDuration,
      from: 0,
      to: 1,
    }),
  },
});

export const MotionDemo = Html.component({
  name: "MotionDemo",
  model: Model,
  message: MotionDemoMessage,
}).make({
  init: () => initialModel,
  update: {
    ClickedReplayCurves: ($) => $.evolve({ motion: replayCurves($.model) }),
    ClickedTarget: ($, { target }) =>
      $.evolve({ motion: chase($.model, target), target }),
    GotMotionMessage: ($, { message }) =>
      $.evolve({ motion: Motion.advance($.model.motion, message) }),
  },
  view,
  subscriptions: ({ model }) =>
    Motion.motionSubscriptions(model.motion, (message) =>
      MotionDemoMessage.GotMotionMessage({ message })
    ),
});
