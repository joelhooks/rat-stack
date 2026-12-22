/* oxlint-disable eslint/max-classes-per-file -- The three host driver ports share their protocol schemas. */
import { Context, Schema } from "effect";
import type { Effect } from "effect";

import type { ProviderFailure } from "./failures.js";
import { Domain, Query, ScanLimit, Text, Window, XId } from "./schemas.js";
import type {
  Handle,
  Post,
  PostBatch,
  ThreadBatch,
  TrendsInput,
  TrendsRead,
  User,
} from "./schemas.js";

const bounds = { window: Window, scanLimit: Schema.Literal(ScanLimit) };

export const ReadPostsRequest = Schema.Struct({ userId: XId, ...bounds });

export const ReadSearchRequest = Schema.Struct({ query: Query, ...bounds });

export const ReadThreadRequest = Schema.Struct({ id: XId, ...bounds });

export const ReadReceptionRequest = Schema.Struct({
  id: XId,
  authorId: XId,
  domain: Domain,
  ...bounds,
});

type ProviderRead<A> = Effect.Effect<A, typeof ProviderFailure.Type>;

export interface XReaderService {
  readonly user: (handle: typeof Handle.Type) => ProviderRead<typeof User.Type>;
  readonly posts: (
    input: typeof ReadPostsRequest.Type
  ) => ProviderRead<typeof PostBatch.Type>;
  readonly post: (id: typeof XId.Type) => ProviderRead<typeof Post.Type>;
  readonly reception: (
    input: typeof ReadReceptionRequest.Type
  ) => ProviderRead<typeof PostBatch.Type>;
  readonly search: (
    input: typeof ReadSearchRequest.Type
  ) => ProviderRead<typeof PostBatch.Type>;
  readonly trends: (
    input: typeof TrendsInput.Type
  ) => ProviderRead<typeof TrendsRead.Type>;
}

export class XReader extends Context.Service<XReader, XReaderService>()(
  "@rat-stack/x/ports/XReader"
) {}

export interface XSearchService {
  readonly search: (
    input: typeof ReadSearchRequest.Type
  ) => ProviderRead<typeof PostBatch.Type>;
  readonly thread: (
    input: typeof ReadThreadRequest.Type
  ) => ProviderRead<typeof ThreadBatch.Type>;
}

export class XSearch extends Context.Service<XSearch, XSearchService>()(
  "@rat-stack/x/ports/XSearch"
) {}

export const MaxMediaPerPost = 20;

export const MaxMediaAltTextLength = 1000;

export const MediaId = Schema.String.check(Schema.isPattern(/^\d{1,19}$/u));

export const MediaIds = Schema.NonEmptyArray(MediaId).check(
  Schema.isMaxLength(MaxMediaPerPost)
);

export const MediaCategory = Schema.Literals([
  "tweet_image",
  "tweet_video",
  "tweet_gif",
  "dm_image",
  "dm_video",
  "dm_gif",
  "subtitles",
]);

export const MediaType = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128)
);

export const MediaAltText = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MaxMediaAltTextLength)
);

export const MediaUploadWrite = Schema.Struct({
  media: Schema.Uint8Array,
  mediaType: MediaType,
  mediaCategory: MediaCategory,
});

export const MediaMetadataWrite = Schema.Struct({
  mediaId: MediaId,
  altText: MediaAltText,
});

export const PostWrite = Schema.Struct({
  text: Text,
  mediaIds: Schema.optionalKey(MediaIds),
});

export const ReplyWrite = Schema.Struct({
  postId: XId,
  text: Text,
  mediaIds: Schema.optionalKey(MediaIds),
});

export const LikeWrite = Schema.Struct({ postId: XId });

export const FollowWrite = Schema.Struct({ userId: XId });

export const DmWrite = Schema.Struct({ userId: XId, text: Text });

export const ArticleDraftWrite = Schema.Struct({ title: Text, body: Text });

export const ArticleId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128)
);

export const ArticlePublishWrite = Schema.Struct({ draftId: ArticleId });

export const MediaUploadReceipt = Schema.Struct({ mediaId: MediaId });

export const MediaMetadataReceipt = Schema.Struct({ mediaId: MediaId });

export const PostReceipt = Schema.Struct({ postId: XId });

export const LikeReceipt = Schema.Struct({ liked: Schema.Boolean });

export const FollowReceipt = Schema.Struct({
  following: Schema.Boolean,
  pending: Schema.Boolean,
});

export const DmReceipt = Schema.Struct({ eventId: XId });

export const DraftReceipt = Schema.Struct({ draftId: ArticleId });

export const PublishReceipt = Schema.Struct({ articleId: ArticleId });

export interface XWriterService {
  readonly mediaUpload: (
    input: typeof MediaUploadWrite.Type
  ) => ProviderRead<typeof MediaUploadReceipt.Type>;
  readonly mediaMetadata: (
    input: typeof MediaMetadataWrite.Type
  ) => ProviderRead<typeof MediaMetadataReceipt.Type>;
  readonly post: (
    input: typeof PostWrite.Type
  ) => ProviderRead<typeof PostReceipt.Type>;
  readonly reply: (
    input: typeof ReplyWrite.Type
  ) => ProviderRead<typeof PostReceipt.Type>;
  readonly like: (
    input: typeof LikeWrite.Type
  ) => ProviderRead<typeof LikeReceipt.Type>;
  readonly follow: (
    input: typeof FollowWrite.Type
  ) => ProviderRead<typeof FollowReceipt.Type>;
  readonly dm: (
    input: typeof DmWrite.Type
  ) => ProviderRead<typeof DmReceipt.Type>;
  readonly articleDraft: (
    input: typeof ArticleDraftWrite.Type
  ) => ProviderRead<typeof DraftReceipt.Type>;
  readonly articlePublish: (
    input: typeof ArticlePublishWrite.Type
  ) => ProviderRead<typeof PublishReceipt.Type>;
}

export class XWriter extends Context.Service<XWriter, XWriterService>()(
  "@rat-stack/x/ports/XWriter"
) {}
