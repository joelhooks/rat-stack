import { UiSchema } from "@effect/ui";
import { ReadOutput, SearchOutput } from "@rat-stack/core/contracts";
import { Schema } from "effect";

export const Message = UiSchema.TaggedEnum({
  ChangedUrl: { draft: Schema.optionalKey(Schema.String), href: Schema.String },
  CompletedReplaceUrl: {},
  FailedRead: {
    generation: Schema.Finite,
    message: Schema.String,
    notFound: Schema.Boolean,
  },
  FailedSearch: { generation: Schema.Finite },
  SubmittedSearch: { value: Schema.String },
  SucceededRead: { document: ReadOutput, generation: Schema.Finite },
  SucceededSearch: { generation: Schema.Finite, result: SearchOutput },
  UpdatedQuery: { value: Schema.String },
});

export const searchFormSubmitted = ({
  fields,
}: {
  readonly fields: Readonly<Record<string, string>>;
}) => Message.SubmittedSearch({ value: fields.q ?? "" });

export const searchQueryEdited = ({ value }: { readonly value: string }) =>
  Message.UpdatedQuery({ value });
