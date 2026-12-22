import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { AckBulletin } from "./ack-bulletin.command.ts";
import { authorize } from "./authority.ts";
import { BulletinAcknowledged } from "./bulletin-acknowledged.event.ts";
import { BulletinPosted } from "./bulletin-posted.event.ts";
import { BulletinState, evolveBulletin } from "./bulletin-state.ts";
import { NotFound } from "./not-found.rejection.ts";
import { PostBulletin } from "./post-bulletin.command.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { BulletinId } from "./values.ts";
import type { BulletinContent } from "./values.ts";
import { checkWrite } from "./write-key.ts";

const contentOf = (
  source: typeof BulletinContent.Type
): typeof BulletinContent.Type => ({
  bucket: source.bucket,
  headline: source.headline,
  body: source.body,
  ownerDesk: source.ownerDesk,
  threadRef: source.threadRef,
});

const sameContent = (
  left: typeof BulletinContent.Type,
  right: typeof BulletinContent.Type
) => JSON.stringify(contentOf(left)) === JSON.stringify(contentOf(right));

export class Bulletin extends Domain.Aggregate(
  "Bulletin",
  {
    id: BulletinId,
    state: BulletinState,
    initial: { record: null, writes: [] },
    commands: [PostBulletin, AckBulletin],
    decide: {
      PostBulletin: Effect.fn("Bulletin.post")(function* post(
        { record, writes },
        command,
        { now }
      ) {
        yield* authorize("PostBulletin", null);

        const { outcome, write } = yield* checkWrite(
          writes,
          command._tag,
          command.idempotencyKey,
          JSON.stringify(command)
        );

        if (record === null) {
          return [
            new BulletinPosted({
              content: contentOf(command),
              postedAt: DateTime.toEpochMillis(now),
              write,
            }),
          ];
        }

        return outcome !== "conflict" && sameContent(record, command)
          ? []
          : yield* new SubmissionConflict({ record: null, bulletin: record });
      }),
      AckBulletin: Effect.fn("Bulletin.acknowledge")(function* acknowledge(
        { record },
        _command,
        { id, now }
      ) {
        yield* authorize("AckBulletin", null);

        if (record === null) {
          return yield* new NotFound({ id, record: null });
        }

        return record.acknowledgedAt === undefined
          ? [
              new BulletinAcknowledged({
                acknowledgedAt: DateTime.toEpochMillis(now),
              }),
            ]
          : [];
      }),
    },
    evolve: evolveBulletin,
    reply: {
      PostBulletin: ({ record }) => ({ bulletin: record }),
      AckBulletin: ({ record }) => ({ bulletin: record }),
    },
  },
  {
    description:
      "One notice from Switchboard that needs no answer, and when the person read it.",
  }
) {}
