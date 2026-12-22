import { describe, expect, it } from "@effect/vitest";
import { Effect, Result, Schema } from "effect";

import { makeFakeX } from "../src/fake.js";
import {
  MaxMediaAltTextLength,
  MaxMediaPerPost,
  MediaAltText,
  MediaCategory,
  MediaIds,
  MediaMetadataWrite,
  MediaUploadWrite,
  PostWrite,
  ReplyWrite,
  XWriter,
} from "../src/ports.js";

const decodeMediaIds = Schema.decodeUnknownEffect(MediaIds);

const decodePostWrite = Schema.decodeUnknownEffect(PostWrite);

const decodeReplyWrite = Schema.decodeUnknownEffect(ReplyWrite);

const decodeMediaUpload = Schema.decodeUnknownEffect(MediaUploadWrite);

const decodeMediaMetadata = Schema.decodeUnknownEffect(MediaMetadataWrite);

const decodeCategory = Schema.decodeUnknownEffect(MediaCategory);

const decodeAltText = Schema.decodeUnknownEffect(MediaAltText);

const makeIds = (count: number) =>
  Array.from({ length: count }, (_, index) => String(1_000_000 + index));

describe("X multi-image write ports", () => {
  it.effect(
    "accepts 1 to 20 ordered media IDs on PostWrite and ReplyWrite and keeps mediaIds optional",
    () =>
      Effect.gen(function* verifyValidWrites() {
        const plainPost = yield* decodePostWrite({ text: "Plain bulletin" });
        expect(plainPost).toEqual({ text: "Plain bulletin" });

        const single = yield* decodePostWrite({
          mediaIds: ["999001"],
          text: "One image",
        });

        expect(single.mediaIds).toEqual(["999001"]);

        const orderedTwenty = makeIds(MaxMediaPerPost).toReversed();

        const fullPost = yield* decodePostWrite({
          mediaIds: orderedTwenty,
          text: "Twenty images in order",
        });

        expect(fullPost.mediaIds).toEqual(orderedTwenty);

        const fullReply = yield* decodeReplyWrite({
          mediaIds: orderedTwenty,
          postId: "1234567890",
          text: "Reply with twenty images",
        });

        expect(fullReply.mediaIds).toEqual(orderedTwenty);
      })
  );

  it.effect(
    "rejects empty mediaIds, more than 20 media IDs, and malformed media IDs",
    () =>
      Effect.gen(function* verifyInvalidMediaIds() {
        const empty = yield* decodeMediaIds([]).pipe(Effect.result);
        expect(Result.isFailure(empty)).toBe(true);

        const tooMany = yield* decodeMediaIds(
          makeIds(MaxMediaPerPost + 1)
        ).pipe(Effect.result);

        expect(Result.isFailure(tooMany)).toBe(true);

        const nonNumeric = yield* decodeMediaIds(["not-an-id"]).pipe(
          Effect.result
        );

        expect(Result.isFailure(nonNumeric)).toBe(true);

        const tooLong = yield* decodeMediaIds(["1".repeat(20)]).pipe(
          Effect.result
        );

        expect(Result.isFailure(tooLong)).toBe(true);

        const postWith21 = yield* decodePostWrite({
          mediaIds: makeIds(MaxMediaPerPost + 1),
          text: "Too many",
        }).pipe(Effect.result);

        expect(Result.isFailure(postWith21)).toBe(true);

        const replyWithEmpty = yield* decodeReplyWrite({
          mediaIds: [],
          postId: "101",
          text: "Empty media array",
        }).pipe(Effect.result);

        expect(Result.isFailure(replyWithEmpty)).toBe(true);
      })
  );

  it.effect(
    "validates MediaUploadWrite categories and MediaMetadataWrite alt text bounds",
    () =>
      Effect.gen(function* verifyMediaContracts() {
        const validCategories = [
          "tweet_image",
          "tweet_video",
          "tweet_gif",
          "dm_image",
          "dm_video",
          "dm_gif",
          "subtitles",
        ] as const;

        for (const category of validCategories) {
          const parsed = yield* decodeCategory(category);
          expect(parsed).toBe(category);
        }

        const badCategory = yield* decodeCategory("profile_banner").pipe(
          Effect.result
        );

        expect(Result.isFailure(badCategory)).toBe(true);

        const upload = yield* decodeMediaUpload({
          media: new Uint8Array([137, 80, 78, 71]),
          mediaCategory: "tweet_image",
          mediaType: "image/png",
        });

        expect(upload.mediaCategory).toBe("tweet_image");

        const metadata = yield* decodeMediaMetadata({
          altText: "Diagram showing twenty ordered image attachments",
          mediaId: "1234567890123456789",
        });

        expect(metadata.mediaId).toBe("1234567890123456789");

        const maxAlt = yield* decodeAltText("a".repeat(MaxMediaAltTextLength));
        expect(maxAlt).toHaveLength(MaxMediaAltTextLength);

        const emptyAlt = yield* decodeAltText("").pipe(Effect.result);
        expect(Result.isFailure(emptyAlt)).toBe(true);

        const overAlt = yield* decodeAltText(
          "a".repeat(MaxMediaAltTextLength + 1)
        ).pipe(Effect.result);

        expect(Result.isFailure(overAlt)).toBe(true);
      })
  );

  it.effect("fake writer refuses media upload, metadata, post, and reply", () =>
    Effect.gen(function* verifyFrozenFakeRefusals() {
      const fake = makeFakeX();

      const uploadResult = yield* XWriter.use((writer) =>
        writer.mediaUpload({
          media: new Uint8Array([1, 2, 3]),
          mediaCategory: "tweet_image",
          mediaType: "image/png",
        })
      ).pipe(Effect.provide(fake.layer), Effect.result);

      expect(Result.isFailure(uploadResult)).toBe(true);

      const metadataResult = yield* XWriter.use((writer) =>
        writer.mediaMetadata({
          altText: "Synthetic diagram",
          mediaId: "42",
        })
      ).pipe(Effect.provide(fake.layer), Effect.result);

      expect(Result.isFailure(metadataResult)).toBe(true);

      const postResult = yield* XWriter.use((writer) =>
        writer.post({
          mediaIds: ["42", "43"],
          text: "Synthetic multi-image post",
        })
      ).pipe(Effect.provide(fake.layer), Effect.result);

      expect(Result.isFailure(postResult)).toBe(true);

      const replyResult = yield* XWriter.use((writer) =>
        writer.reply({
          mediaIds: ["42", "43"],
          postId: "101",
          text: "Synthetic multi-image reply",
        })
      ).pipe(Effect.provide(fake.layer), Effect.result);

      expect(Result.isFailure(replyResult)).toBe(true);
    })
  );
});
