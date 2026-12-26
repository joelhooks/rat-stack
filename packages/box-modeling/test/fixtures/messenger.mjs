/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment -- A badly behaved messenger, run by itself without types. */
import { argv } from "node:process";
import { setTimeout } from "node:timers/promises";

if (argv.at(2) === "ignores") {
  process.on("SIGTERM", () => {
    process.stderr.write("no");
  });
  await setTimeout(20_000);
}

const lump = "x".repeat(1024 * 1024);

let sent = 0;

const more = () => {
  while (sent < 320) {
    sent += 1;

    if (!process.stderr.write(lump)) {
      process.stderr.once("drain", more);

      return;
    }
  }

  process.exit(1);
};

more();
