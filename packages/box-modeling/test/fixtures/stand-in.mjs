/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment -- A stand-in for the engine's command, run by itself without types. */
import { appendFileSync } from "node:fs";
import { argv } from "node:process";
import { setTimeout } from "node:timers/promises";

const log = argv.at(2);

const mode = argv.at(3);

const session = argv.at(5);

const verb = argv.at(6);

const say = (value) => {
  process.stdout.write(value);
};

appendFileSync(log, `${session} ${verb}\n`);

if (verb === "session.shutdown") {
  say(JSON.stringify({ result: {} }));
} else if (mode === "slow") {
  await setTimeout(60_000);
} else if (mode === "stubborn") {
  process.on("SIGTERM", () => {
    appendFileSync(log, `${session} ignored\n`);
  });
  await setTimeout(20_000);
} else if (mode === "flood") {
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
} else if (mode === "broken") {
  process.stderr.write(
    JSON.stringify({
      error: { code: "SCRIPT", message: "Error: BOX_REFUSED it can't." },
    })
  );
  process.exitCode = 1;
} else if (mode === "nonsense") {
  say("not an answer");
} else {
  const cage = {
    positions: [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
    ],
    faces: [[0, 1, 2]],
  };

  say(JSON.stringify({ detail: { logs: [JSON.stringify(cage)] } }));
}
