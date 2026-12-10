import * as Domain from "@alchemy.run/domain";
import { Context, Schema } from "effect";
import type { Effect } from "effect";

import type { TemplateImage } from "./template.ts";

export const ImageUnavailable = Domain.Rejection(
  "ImageUnavailable",
  { message: Schema.String },
  {
    httpApiStatus: 422,
    description: "Upload the matching base image before saving a template.",
  }
);

export class ImageVerifier extends Context.Service<
  ImageVerifier,
  (
    image: typeof TemplateImage.Type
  ) => Effect.Effect<void, typeof ImageUnavailable.Type>
>()("@rat-stack/memes/image-verifier/ImageVerifier") {}
