import { Option } from "effect";
import { Html, HtmlSubscription } from "effect/ui/html";

import { view } from "../features/overlay/overlay.js";
import { Inspect } from "./devtools.js";
import { InspectorMessage } from "./message.js";
import {
  idleRequest,
  InspectorRequest,
  Model,
  pendingRequest,
} from "./model.js";
import type { InspectorModel } from "./model.js";

export const initialInspector = () =>
  Model.make({
    capability: "search",
    from: "0",
    generation: 0,
    input: "{}",
    open: false,
    person: Option.none(),
    personName: "ada",
    request: idleRequest,
    tab: "calls",
    to: "1",
    value: null,
  });

export const RatInspector = Html.component({
  name: "RatInspector",
  model: Model,
  message: InspectorMessage,
}).make({
  init: initialInspector,
  subscriptions: ({ model }) => [
    HtmlSubscription.shortcuts([
      {
        key: "k",
        mod: true,
        message: InspectorMessage.Toggled(),
        whileTyping: true,
      },
      ...(model.open
        ? [
            {
              key: "Escape",
              message: InspectorMessage.Closed(),
              whileTyping: true,
            },
          ]
        : []),
    ]),
  ],
  update: ($, message) => {
    const { model } = $;

    const request = (
      operation: Parameters<typeof Inspect.make>[0]["operation"],
      current = model
    ) => {
      const next = {
        ...current,
        generation: model.generation + 1,
        request: pendingRequest,
      };

      return $.set(next).run(
        Inspect.make({
          capability: next.capability,
          from: next.from,
          generation: next.generation,
          input: next.input,
          operation,
          person: next.person,
          personName: next.personName,
          to: next.to,
        })
      );
    };

    const refresh = (current: InspectorModel) =>
      current.tab === "session" ? current : request(current.tab, current);

    return InspectorMessage.match(message, {
      ChangedCapability: ({ value }) => $.evolve({ capability: value }),
      ChangedFrom: ({ value }) => $.evolve({ from: value }),
      ChangedInput: ({ value }) => $.evolve({ input: value }),
      ChangedPersonName: ({ value }) => $.evolve({ personName: value }),
      ChangedTo: ({ value }) => $.evolve({ to: value }),
      Closed: () => $.evolve({ open: false }),
      Compared: () => request("diff"),
      CreatedPerson: ({ generation, personId }) =>
        generation === model.generation
          ? $.evolve({
              person: Option.some(personId),
              request: idleRequest,
            })
          : model,
      Described: () => request("describe"),
      Failed: ({ generation, message: failure }) =>
        generation === model.generation
          ? $.evolve({
              request: InspectorRequest.cases.Failed.make({ message: failure }),
            })
          : model,
      Loaded: ({ generation, value }) =>
        generation === model.generation
          ? $.evolve({ request: idleRequest, value })
          : model,
      ReadRecorded: () => request("get"),
      Refreshed: () => refresh(model),
      Replayed: () => request("replay"),
      SelectedContract: ({ name }) =>
        request("describe", { ...model, capability: name }),
      SelectedTab: ({ tab }) => refresh({ ...model, tab, value: null }),
      SignedIn: () => request("person"),
      Submitted: () => request("run"),
      Toggled: () =>
        model.open
          ? $.evolve({ open: false })
          : refresh({ ...model, open: true }),
      UsedDefaultPerson: () => $.evolve({ person: Option.none() }),
    });
  },
  view,
});
