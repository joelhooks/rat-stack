import { glossaryFirstUseWarnings as sharedGlossaryFirstUseWarnings } from "@rat-stack/lore/wiki-compiler";

import type { GlossaryEntry } from "./content-lib.ts";

export type { GlossaryFirstUseWarning } from "@rat-stack/lore/wiki-compiler";

export { glossaryFirstUseWarningText } from "@rat-stack/lore/wiki-compiler";

export const glossaryFirstUseWarnings = (
  file: string,
  source: string,
  terms: readonly GlossaryEntry[]
) => sharedGlossaryFirstUseWarnings(file, source, terms);
