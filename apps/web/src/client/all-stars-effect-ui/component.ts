import { Html } from "effect/ui/html";

import { view } from "../../features/all-stars-effect-ui/view.js";
import { AllStarsProps, Model, Message } from "./model.js";

export const AllStarsPage = Html.component({
  name: "AllStarsPage",
  props: AllStarsProps,
  model: Model,
  message: Message,
}).make({
  init: () => ({ query: "" }),
  update: (_, { query }) => ({ query }),
  view: (h, model) => view(h, h.props, model),
});
