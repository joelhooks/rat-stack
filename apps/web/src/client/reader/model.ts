import { Schema } from "effect";

import { bibliographySourceSchema } from "../../../../site/scripts/component-data.js";
import {
  ReaderPageDescriptor,
  ReaderReferences,
} from "../../page-descriptor.js";
import { Model as MotionDemoModel } from "../motion/effect-ui-model.js";
import { CopyPrompt } from "../reader-copy-prompt.js";
import { ReaderBlock } from "../reader-document.js";
import { ReaderBreadcrumb, ReaderNodeSchema } from "../reader-node.js";
import { Model as TubeModel } from "../tube/model.js";

export { ReaderReferences } from "../../page-descriptor.js";

export const ReaderFlags = Schema.Struct({
  agentMarkdown: Schema.OptionFromOptional(Schema.String),
  bibliography: Schema.Array(bibliographySourceSchema),
  blocks: Schema.Array(ReaderBlock),
  bodyNodes: Schema.OptionFromOptional(Schema.Array(ReaderNodeSchema)),
  breadcrumb: Schema.OptionFromOptional(ReaderBreadcrumb),
  codeFences: Schema.Array(
    Schema.Struct({ html: Schema.String, value: Schema.String })
  ),
  copyPrompts: Schema.Array(CopyPrompt),
  heading: Schema.String,
  motion: Schema.OptionFromOptional(MotionDemoModel),
  newsTitle: Schema.OptionFromOptional(Schema.String),
  origin: Schema.String,
  page: ReaderPageDescriptor,
  references: Schema.OptionFromOptional(ReaderReferences),
  snippets: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      html: Schema.String,
      lines: Schema.String,
      path: Schema.String,
      repo: Schema.String,
    })
  ),
  terms: Schema.Array(Schema.String),
  tube: Schema.OptionFromOptional(TubeModel),
});

export type ReaderPageFlags = typeof ReaderFlags.Type;
