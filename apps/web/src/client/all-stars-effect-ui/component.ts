import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { Html } from "effect/ui/html";

import { view } from "../../features/all-stars-effect-ui/view.js";
import { AllStarsProps, Model, Message, initial, transition } from "./model.js";

const Navigate = Command.make(
  "community/Navigate",
  { args: { id: Schema.String, history: Schema.Array(Schema.String) } },
  ({ id, history }) =>
    Effect.sync(() => {
      window.history.pushState(
        { community: history },
        "",
        `#${encodeURIComponent(id)}`
      );
      document.querySelector<HTMLElement>("#community-selection")?.focus();

      return Message.Navigated();
    })
);

export const AllStarsPage = Html.component({
  name: "AllStarsPage",
  props: AllStarsProps,
  model: Model,
  message: Message,
}).make({
  init: ({ props }) => initial(props),
  update: ($, message) => {
    const next = transition($.props, $.model, message);

    return Message.is("Pivot")(message) ||
      Message.is("Back")(message) ||
      Message.is("Reset")(message)
      ? $.set(next).run(
          Navigate.make({ id: next.selectedNodeId, history: next.history })
        )
      : next;
  },
  view: (h, model) => view(h, h.props, model),
});
