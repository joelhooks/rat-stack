import { easingNames, easings, Tween } from "@rat-stack/motion";
import type { EasingName } from "@rat-stack/motion";
import type { Html } from "effect/ui/html";

import { MotionDemoMessage } from "../../client/motion/effect-ui-model.js";
import type { MotionDemoModel } from "../../client/motion/effect-ui-model.js";
import {
  stageHeight,
  stageWidth,
  targetIds,
  targetPoint,
} from "../../client/motion/geometry.js";
import type { TargetIdValue } from "../../client/motion/geometry.js";
import { motionCopy, targetNames } from "./copy.js";
import { motionStyles } from "./motion.styles.js";

type MotionHtml = Html.H<typeof MotionDemoMessage.Type>;

const PLOT_SIZE = 100;

const PLOT_SAMPLES = 48;

const plotY = (value: number) => PLOT_SIZE - value * PLOT_SIZE;

const curvePoints = (name: EasingName) =>
  Array.from({ length: PLOT_SAMPLES + 1 }, (_, index) => {
    const progress = index / PLOT_SAMPLES;

    return `${progress * PLOT_SIZE},${plotY(easings[name](progress))}`;
  }).join(" ");

const guide = (h: MotionHtml, y: number) =>
  h.el("line").attrs({
    class: motionStyles.guide,
    x1: "0",
    x2: String(PLOT_SIZE),
    y1: String(y),
    y2: String(y),
  });

const curvePlot = (h: MotionHtml, name: EasingName, progress: number) =>
  h.li.key(name).children(
    h.figure.class(motionStyles.figure).children(
      h
        .el("svg")
        .attrs({
          "aria-label": `${name} easing curve`,
          class: motionStyles.plot,
          role: "img",
          viewBox: "-6 -45 112 190",
        })
        .children(
          guide(h, PLOT_SIZE),
          guide(h, 0),
          h
            .el("polyline")
            .attrs({ class: motionStyles.curve, points: curvePoints(name) }),
          h.el("circle").attrs({
            class: motionStyles.dot,
            cx: String(progress * PLOT_SIZE),
            cy: String(plotY(easings[name](progress))),
            r: "5",
          })
        ),
      h.figcaption.class(motionStyles.caption).children(h.code(name))
    )
  );

const galleryView = (h: MotionHtml, model: MotionDemoModel) => {
  const progress = Tween.sample(
    model.motion.tweens.gallery,
    model.motion.clock.now
  );

  return h.section
    .attr("aria-labelledby", "motion-gallery")
    .class(motionStyles.section)
    .children(
      h.h2.attr("id", "motion-gallery").children(motionCopy.galleryHeading),
      h.p(motionCopy.galleryIntro),
      h.button
        .attrs({ tabindex: "0", type: "button" })
        .on("click", MotionDemoMessage.ClickedReplayCurves())
        .children(motionCopy.replayLabel),
      h.ul
        .class(motionStyles.gallery)
        .children(...easingNames.map((name) => curvePlot(h, name, progress)))
    );
};

const targetMarker = (h: MotionHtml, id: TargetIdValue) => {
  const { x, y } = targetPoint(id);

  return h
    .el("circle")
    .key(id)
    .attrs({
      class: motionStyles.marker,
      cx: String(x),
      cy: String(y),
      r: "12",
    });
};

const targetButton = (
  h: MotionHtml,
  model: MotionDemoModel,
  id: TargetIdValue
) =>
  h.button
    .key(id)
    .attrs({
      "aria-pressed": model.target === id ? "true" : "false",
      tabindex: "0",
      type: "button",
    })
    .on("click", MotionDemoMessage.ClickedTarget({ target: id }))
    .children(targetNames[id]);

const chaseView = (h: MotionHtml, model: MotionDemoModel) => {
  const { clock, springs, tweens } = model.motion;
  const [springX = 0, springY = 0] = springs.chaser.position;

  return h.section
    .attr("aria-labelledby", "motion-chase")
    .class(motionStyles.section)
    .children(
      h.h2.attr("id", "motion-chase").children(motionCopy.chaseHeading),
      h.p(motionCopy.chaseIntro),
      h
        .el("svg")
        .attrs({
          "aria-label": motionCopy.stageLabel,
          class: motionStyles.stage,
          role: "img",
          viewBox: `0 0 ${stageWidth} ${stageHeight}`,
        })
        .children(
          ...targetIds.map((id) => targetMarker(h, id)),
          h.el("circle").attrs({
            class: motionStyles.tween,
            cx: String(Tween.sample(tweens.tweenX, clock.now)),
            cy: String(Tween.sample(tweens.tweenY, clock.now)),
            r: "9",
          }),
          h.el("rect").attrs({
            class: motionStyles.spring,
            height: "12",
            width: "12",
            x: String(springX - 6),
            y: String(springY - 6),
          })
        ),
      h.p
        .class(motionStyles.legend)
        .children(
          h.span(`○ ${motionCopy.tweenLabel}`),
          h.span(`■ ${motionCopy.springLabel}`)
        ),
      h.fieldset
        .class(motionStyles.targets)
        .children(
          h.legend(motionCopy.targetsLegend),
          ...targetIds.map((id) => targetButton(h, model, id))
        )
    );
};

export const view = (h: MotionHtml, model: MotionDemoModel) =>
  h.div(chaseView(h, model), galleryView(h, model));
