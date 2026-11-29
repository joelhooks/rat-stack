import { Toggle as KitToggle } from "@effect/ui-kit/Toggle";
import * as stylex from "@stylexjs/stylex";

import { cafeStyles } from "../cafe/cafe.stylex.js";

// @effect-diagnostics-next-line experimentalApiUsage:off -- The directory wrapper tracks the pinned UI Kit Toggle signature.
export const Toggle: typeof KitToggle = (h, options) =>
  // @effect-diagnostics-next-line experimentalApiUsage:off -- Only this wrapper calls the pinned headless Toggle.
  KitToggle(h, options).class(
    stylex.props(cafeStyles.badge, options.props.pressed && cafeStyles.pressed)
      .className ?? ""
  );
