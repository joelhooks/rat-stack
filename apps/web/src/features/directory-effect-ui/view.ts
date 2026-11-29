import type { Html } from "@effect/ui/html";
import {
  cafeDomain,
  cafeLetterInitial,
  cafeLetters,
  filterCafeProjects,
  githubProfileUrl,
  verifiedLetters,
  xProfileUrl,
} from "@rat-stack/core/contracts";
import type {
  CafeLetterValue,
  CafeProjectValue,
} from "@rat-stack/core/contracts";

import {
  DirectoryMessage,
  firstLetterToggle,
} from "../../client/directory-effect-ui/model.js";
import { cafeStyles } from "../cafe/cafe.styles.js";
import {
  cafeSubmissionPrompt,
  directoryCopy,
  letterNames,
  projectCount,
} from "../cafe/copy.js";
import { Toggle } from "./toggle.js";

type DirectoryHtml = Html.H<typeof DirectoryMessage.Type>;

const externalLink = (h: DirectoryHtml, href: string, label: string) =>
  h.a.attrs({ href, rel: "noopener noreferrer" }).children(label);

const authorView = (
  h: DirectoryHtml,
  { github, x }: CafeProjectValue["author"],
  fallback: string
) => {
  if (github !== null) {
    return externalLink(h, githubProfileUrl(github), github);
  }

  if (x !== null) {
    return externalLink(h, xProfileUrl(x), `@${x}`);
  }

  return h.span(fallback);
};

const badgeView = (
  h: DirectoryHtml,
  project: CafeProjectValue,
  letter: CafeLetterValue
) => {
  const label = `${letterNames[letter]}: ${project.stack[letter] ?? ""}`;

  return h.abbr
    .key(letter)
    .class(cafeStyles.badge)
    .attrs({ title: label, "aria-label": label })
    .children(cafeLetterInitial[letter]);
};

const projectView = (h: DirectoryHtml, project: CafeProjectValue) =>
  h.li
    .key(project.url)
    .class(cafeStyles.item)
    .children(
      h.article(
        h.p(
          externalLink(h, project.url, project.title),
          h.span
            .class(cafeStyles.badges)
            .children(
              ...verifiedLetters(project).map((letter) =>
                badgeView(h, project, letter)
              )
            )
        ),
        h.p(project.summary),
        h.p
          .class(cafeStyles.meta)
          .children(
            "by ",
            authorView(h, project.author, cafeDomain(project.url)),
            ` · updated ${project.date}`,
            ...(project.stars === null ? [] : [` · ${project.stars} stars`])
          )
      )
    );

const letterToggle = (
  h: DirectoryHtml,
  selected: readonly CafeLetterValue[],
  letter: CafeLetterValue
) => {
  const button =
    letter === cafeLetters[0] ? h.button.ref(firstLetterToggle) : h.button;

  return Toggle(h, {
    class:
      "inline-block h-auto min-w-[1.5em] rounded-[4px] border-solid border-rule-strong bg-button px-[0.25em] py-0 text-[length:revert] text-button-ink leading-[1.2] font-bold hover:bg-button hover:text-button-ink hover:data-[pressed]:bg-brand-soft hover:data-[pressed]:text-brand-soft-foreground",
    element: button.key(letter),
    props: { pressed: selected.includes(letter) },
    onToggle: () => DirectoryMessage.ToggledStackLetter({ letter }),
  }).children(letterNames[letter]);
};

export const view = (
  h: DirectoryHtml,
  projects: readonly CafeProjectValue[],
  selected: readonly CafeLetterValue[]
) => {
  const shown = filterCafeProjects(projects, selected);

  return h.div(
    h.p(directoryCopy.intro),
    h.fieldset
      .class(cafeStyles.filter)
      .children(
        h.legend(directoryCopy.filterLegend),
        ...cafeLetters.map((letter) => letterToggle(h, selected, letter)),
        ...(selected.length === 0
          ? []
          : [
              h.button
                .attr("type", "button")
                .on("click", DirectoryMessage.ClearedStackLetters())
                .children(directoryCopy.clearLabel),
            ])
      ),
    h.p
      .attrs({ "aria-live": "polite", role: "status" })
      .children(projectCount(shown.length)),
    h.ul
      .class(cafeStyles.list)
      .children(...shown.map((project) => projectView(h, project))),
    h.p(cafeSubmissionPrompt)
  );
};
