import { Option } from "effect";

import { readerPageWithSlot } from "../reader-effect-ui/component.js";
import { Tube } from "./component.js";

export const TubeReaderPage = readerPageWithSlot((h, props) =>
  Option.isSome(props.tube) ? Tube(h, { props: props.tube.value }) : undefined
);
