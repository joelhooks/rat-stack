import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { expect, it } from "@effect/vitest";
import { easingNames } from "@rat-stack/motion";
import { REDUCED_MOTION_QUERY } from "@rat-stack/motion/effect-ui";
import { Effect } from "effect";

import { MotionDemo } from "../src/client/motion/effect-ui.js";
import { motionCopy } from "../src/features/motion/copy.js";
import { motionStyles } from "../src/features/motion/motion.styles.js";

const centre = HtmlLocator.role("button", { name: "centre" });

const topLeft = HtmlLocator.role("button", { name: "top left" });

const replay = HtmlLocator.role("button", { name: "Replay curves" });

it.effect("the gallery plots every easing by name", () =>
  Effect.gen(function* gallery() {
    const scene = yield* HtmlScene.make(MotionDemo, {});

    for (const name of easingNames) {
      scene
        .expect(HtmlLocator.role("img", { name: `${name} easing curve` }))
        .toExist();
    }

    scene.expect(replay).toExist();
  })
);

it.effect("choosing a target presses its button and animates toward it", () =>
  Effect.gen(function* chase() {
    const scene = yield* HtmlScene.make(MotionDemo, {});
    const stage = HtmlLocator.role("img", { name: motionCopy.stageLabel });
    scene.expect(stage).toExist();
    scene.expect(centre).toHaveAttribute("aria-pressed", "true");
    scene.click(topLeft).frame(50);
    scene.expect(topLeft).toHaveAttribute("aria-pressed", "true");
    scene.expect(centre).toHaveAttribute("aria-pressed", "false");
    const square = Locator.attr("class", motionStyles.spring);
    scene.expect(square).toHaveAttribute("x", /^1[0-3][0-9]\./u);
    scene.mediaQuery(REDUCED_MOTION_QUERY, true);
    scene.expect(square).toHaveAttribute("x", "34");
    expect(() => scene.frame(16)).toThrow(
      "nothing listens for animation frames"
    );
    scene.click(replay).click(centre);
    scene.expect(square).toHaveAttribute("x", "144");
    scene.mediaQuery(REDUCED_MOTION_QUERY, false).click(replay).frame(16);
    scene
      .expect(
        Locator.inside(
          HtmlLocator.role("img", { name: "linear easing curve" }),
          Locator.attr("class", motionStyles.dot)
        )
      )
      .toHaveAttribute("cx", /^0\.6/u);
  })
);
