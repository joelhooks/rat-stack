import { readerPageWithSlot } from "../reader-effect-ui/component.js";
import { MotionDemo } from "./effect-ui.js";

export const MotionReaderPage = readerPageWithSlot((h) =>
  MotionDemo(h, { key: "motion-demo" })
);
