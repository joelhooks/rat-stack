import { toCommand } from "@rat-stack/capability";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";

import {
  createAddress,
  listAddresses,
  listMessages,
  readMessage,
  waitForMessage,
  deleteAddress,
} from "./contracts.js";
import { configuredClient } from "./http.js";
import { fleetMcpStdio } from "./mcp.js";

export const burnerMailCommand = Command.make("burner-mail").pipe(
  Command.withSubcommands([
    toCommand(createAddress, { name: "create" }).pipe(
      Command.provide(configuredClient)
    ),
    toCommand(listAddresses, { name: "list" }).pipe(
      Command.provide(configuredClient)
    ),
    toCommand(listMessages, { name: "messages" }).pipe(
      Command.provide(configuredClient)
    ),
    toCommand(readMessage, { name: "read" }).pipe(
      Command.provide(configuredClient)
    ),
    toCommand(waitForMessage, { name: "wait" }).pipe(
      Command.provide(configuredClient)
    ),
    toCommand(deleteAddress, { name: "delete" }).pipe(
      Command.provide(configuredClient)
    ),
    Command.make("mcp", {}, () =>
      Layer.launch(fleetMcpStdio).pipe(Effect.orDie)
    ),
  ])
);

export const runBurnerMail = Command.runWith(burnerMailCommand, {
  version: "0.1.0",
});
