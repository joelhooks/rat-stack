/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment -- Another process that writes to the file, run by itself without types. */
import { argv, stdout } from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";

const database = new DatabaseSync(argv.at(2));

database.exec("BEGIN IMMEDIATE");

database.exec(
  "INSERT INTO receipts (stream, command, receipt) VALUES ('other', 'one', '{}')"
);

stdout.write("held");

await setTimeout(300);

database.exec("COMMIT");

database.close();
