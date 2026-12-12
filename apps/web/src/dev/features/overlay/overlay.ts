import {
  ratListActors,
  ratListCalls,
  ratListContracts,
} from "@rat-stack/devtools/contracts";
import { Match, Option, Schema } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { focusRing } from "../../../features/chrome.styles.js";
import { InspectorMessage } from "../../client/message.js";
import { InspectorRequest, Tab } from "../../client/model.js";
import type { InspectorModel } from "../../client/model.js";

type InspectorHtml = Html.H<typeof InspectorMessage.Type>;

const CallRow = Schema.Struct({
  as: Schema.Json,
  capability: Schema.String,
  durationMs: Schema.Int,
  index: Schema.Int,
  outcome: Schema.Struct({ _tag: Schema.String }),
});

const actionButton = (
  h: InspectorHtml,
  name: string,
  message: typeof InspectorMessage.Type
) =>
  h.button
    .attr("type", "button")
    .class(focusRing)
    .on("click", message)
    .children(name);

const tableHeader = (h: InspectorHtml, labels: readonly string[]) =>
  h.thead(
    h.tr(...labels.map((label) => h.th.attr("scope", "col").children(label)))
  );

const panelValue = (h: InspectorHtml, model: InspectorModel) => {
  if (Schema.is(ratListCalls.output)(model.value)) {
    const rows = model.value.entries
      .toReversed()
      .flatMap((entry) => (Schema.is(CallRow)(entry) ? [entry] : []));

    return h.table
      .attr(
        "aria-busy",
        InspectorRequest.guards.Pending(model.request) ? "true" : "false"
      )
      .children(
        h.caption("Recent server calls"),
        tableHeader(h, ["#", "Capability", "Outcome", "ms", "Identity"]),
        h.tbody(
          ...rows.map((row) =>
            h.tr.key(String(row.index)).children(
              h.td(
                h.button
                  .attr("type", "button")
                  .attr("aria-label", `Select call ${row.index}`)
                  .class(focusRing)
                  .on(
                    "click",
                    InspectorMessage.ChangedFrom({ value: String(row.index) })
                  )
                  .children(String(row.index))
              ),
              h.td(row.capability),
              h.td(row.outcome._tag),
              h.td(String(row.durationMs)),
              h.td(row.as === null ? "" : JSON.stringify(row.as))
            )
          )
        )
      );
  }

  if (Schema.is(ratListContracts.output)(model.value)) {
    return h.div(
      ...model.value.contracts.map((contract) =>
        h.button
          .key(contract.name)
          .attr("type", "button")
          .attr("title", contract.description)
          .class(focusRing)
          .on(
            "click",
            InspectorMessage.SelectedContract({ name: contract.name })
          )
          .children(contract.name)
      )
    );
  }

  if (Schema.is(ratListActors.output)(model.value)) {
    return h.table(
      h.caption("Server machine actors"),
      tableHeader(h, ["Machine", "State", "Status", "Transitions"]),
      h.tbody(
        ...model.value.actors.map((actor) =>
          h.tr
            .key(actor.actorId)
            .children(
              h.td(actor.machine),
              h.td(JSON.stringify(actor.state)),
              h.td(actor.status),
              h.td(String(actor.transitions))
            )
        )
      )
    );
  }

  return h.pre(JSON.stringify(model.value, null, 2));
};

const fields = (
  h: InspectorHtml,
  model: InspectorModel
): readonly View.Input<typeof InspectorMessage.Type>[] =>
  Match.value(model.tab).pipe(
    Match.when("contracts", () => [
      h.input
        .attr("id", "rat-capability")
        .attr("aria-label", "Capability name")
        .value(model.capability)
        .on("input", ({ value }) =>
          InspectorMessage.ChangedCapability({ value })
        ),
      actionButton(h, "Describe", InspectorMessage.Described()),
      h.textarea
        .attr("id", "rat-input")
        .attr("aria-label", "Input as JSON")
        .value(model.input)
        .on("input", ({ value }) => InspectorMessage.ChangedInput({ value })),
      actionButton(h, `Run ${model.capability}`, InspectorMessage.Submitted()),
    ]),
    Match.when("calls", () => [
      h.input
        .attr("id", "rat-recorded-call")
        .attr("aria-label", "Recorded call index")
        .value(model.from)
        .on("input", ({ value }) => InspectorMessage.ChangedFrom({ value })),
      actionButton(h, "Read call", InspectorMessage.ReadRecorded()),
      actionButton(h, "Replay and diff", InspectorMessage.Replayed()),
      h.input
        .attr("id", "rat-comparison-call")
        .attr("aria-label", "Comparison call index")
        .value(model.to)
        .on("input", ({ value }) => InspectorMessage.ChangedTo({ value })),
      actionButton(h, "Diff calls", InspectorMessage.Compared()),
    ]),
    Match.when("session", () => [
      h.input
        .attr("id", "rat-person-name")
        .attr("aria-label", "Test person name")
        .value(model.personName)
        .on("input", ({ value }) =>
          InspectorMessage.ChangedPersonName({ value })
        ),
      actionButton(
        h,
        `Sign in ${model.personName}@rat.test`,
        InspectorMessage.SignedIn()
      ),
      h.p(
        Option.match(model.person, {
          onNone: () => "Contracts run as the dev server's default person.",
          onSome: (person) => `Contracts run as ${person}.`,
        })
      ),
      actionButton(
        h,
        "Use the default person",
        InspectorMessage.UsedDefaultPerson()
      ),
    ]),
    Match.when("machines", () => []),
    Match.exhaustive
  );

export const view = (h: InspectorHtml, model: InspectorModel) =>
  h.div(
    h.button
      .attr("type", "button")
      .attr("aria-label", "Rat devtools (⌘K)")
      .attr("aria-expanded", model.open ? "true" : "false")
      .class(`rat-trigger ${focusRing}`)
      .on("click", InspectorMessage.Toggled())
      .children("🐀"),
    model.open &&
      h.section
        .attr("aria-label", "Rat devtools")
        .class("rat-panel")
        .children(
          h.header(
            h.nav(
              ...Tab.literals.map((tab) =>
                h.button
                  .attr("type", "button")
                  .attr("aria-pressed", model.tab === tab ? "true" : "false")
                  .on("click", InspectorMessage.SelectedTab({ tab }))
                  .children(tab)
              )
            ),
            actionButton(h, "Close", InspectorMessage.Closed())
          ),
          h.div.class("rat-body").children(
            actionButton(h, "Refresh", InspectorMessage.Refreshed()),
            ...fields(h, model),
            InspectorRequest.match(model.request, {
              Failed: ({ message }) =>
                message.length > 0 &&
                h.p.attr("role", "alert").children(message),
              Idle: () => null,
              Pending: () => h.p.attr("role", "status").children("Loading…"),
            }),
            h.div.key("inspection-result").children(panelValue(h, model))
          )
        )
  );
