import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  auditSkillDirectory,
  isPublicSkillFile,
} from "./public-skill-files.ts";

export interface LogPage {
  readonly sourcePath: string;
  readonly routePath: string;
  readonly title: string;
}

const repository = "https://github.com/joelhooks/rat-stack";

export const historyArgs = [
  "log",
  "--no-merges",
  "--full-history",
  "--find-renames=100%",
  "--name-status",
  "--format=%x1e%H%x09%cs%x09%ct%x09%P%x09%s",
  "--",
  ".brain/resources",
  ".brain/areas",
  "skills",
  "VISION.md",
  "AGENTS.md",
  "README.md",
];

const contentPath =
  /^(?:\.brain\/(?:resources|areas)\/|skills\/)[\w./-]+$|^(?:VISION|AGENTS|README)\.md$/u;

const publicLabel = (text: string) =>
  text
    .replaceAll(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/giu, "[email omitted]")
    .replaceAll(
      /(?:\/(?:Users|home|private|tmp|Volumes)\/|[A-Z]:\\)[^\s]+/gu,
      "[path omitted]"
    )
    .replaceAll(
      /[\\`*_[\]{}<>]/gu,
      (character) => `&#${character.codePointAt(0)};`
    );

const historyLinks = (
  sourcePath: string,
  title: string,
  subject: string,
  commit: string,
  fallbackHref: string
) => {
  if (sourcePath.startsWith(auditSkillDirectory)) {
    const href = `/${sourcePath}`.replace(/\/SKILL\.md$/u, "");

    return { changeLabel: subject, label: `[${title}](${href})` };
  }

  return {
    changeLabel: `[${subject}](${repository}/commit/${commit})`,
    label: `[${title}](${fallbackHref})`,
  };
};

const isBrainSuffixRename = (from: string, to: string) =>
  from.startsWith(".brain/") &&
  from.endsWith(".svx") &&
  to === `${from.slice(0, -4)}.mdfx`;

const publicHistoryChanges = (change: string) => {
  const [status, from, to] = change.split("\t");

  if (status !== "R100" || from === undefined || to === undefined) {
    return [change];
  }

  return isBrainSuffixRename(from, to) ? [] : [`D\t${from}`, `A\t${to}`];
};

export const brainChangeArgs = (sourcePath: string) => [
  "log",
  "--follow",
  "-n",
  "1",
  "--find-renames=100%",
  "--name-status",
  "--date=short",
  "--format=%x1e%ad%x09%H",
  "--",
  sourcePath,
];

export const brainRenameParent = (history: string) => {
  const [, record = ""] = history.split("\u001E");
  const [header = "", ...changes] = record.trim().split("\n");
  const [, hash] = header.split("\t");

  for (const change of changes) {
    const [status, from, to] = change.split("\t");

    if (
      status === "R100" &&
      from !== undefined &&
      to !== undefined &&
      isBrainSuffixRename(from, to) &&
      hash !== undefined
    ) {
      return { sourcePath: from, revision: `${hash}^` };
    }
  }

  return null;
};

export const dailyLogMarkdown = (
  history: string,
  pages: readonly LogPage[],
  unavailable?: string
) => {
  const bySource = new Map(pages.map((page) => [page.sourcePath, page]));

  for (const page of pages) {
    if (
      page.sourcePath.startsWith(".brain/") &&
      page.sourcePath.endsWith(".mdfx")
    ) {
      const legacy = `${page.sourcePath.slice(0, -5)}.svx`;

      if (!bySource.has(legacy)) {
        bySource.set(legacy, page);
      }
    }
  }

  const entries = history
    .split("\u001E")
    .flatMap((record) => {
      const [header = "", ...changes] = record.trim().split("\n");

      const match =
        /^(?<hash>[a-f0-9]{40})\t(?<day>\d{4}-\d{2}-\d{2})\t(?<time>\d+)\t(?<parents>[a-f0-9 ]*)\t(?<subject>.*)$/u.exec(
          header
        );

      const fields = match?.groups;

      if (
        !fields ||
        (fields.parents ?? "").split(" ").filter(Boolean).length > 1
      ) {
        return [];
      }

      return changes.flatMap(publicHistoryChanges).flatMap((change) => {
        const [status, sourcePath] = change.split("\t");

        if (
          sourcePath === undefined ||
          sourcePath === "" ||
          !contentPath.test(sourcePath) ||
          !isPublicSkillFile(sourcePath) ||
          !["A", "M", "T", "D"].includes(status ?? "")
        ) {
          return [];
        }

        const page = status === "D" ? undefined : bySource.get(sourcePath);

        const title = publicLabel(
          page?.title ?? sourcePath.split("/").at(-1) ?? "Content page"
        );

        const revision =
          status === "D" ? fields.parents?.split(" ")[0] : fields.hash;

        const { changeLabel, label } = historyLinks(
          sourcePath,
          title,
          publicLabel(fields.subject ?? ""),
          fields.hash ?? "",
          page?.routePath ?? `${repository}/blob/${revision}/${sourcePath}`
        );

        return [
          {
            day: fields.day ?? "",
            hash: fields.hash ?? "",
            line: `- ${label} — ${status === "A" ? "new page" : "edited"}: ${changeLabel}`,
            time: Number(fields.time),
          },
        ];
      });
    })
    .toSorted(
      (left, right) =>
        right.day.localeCompare(left.day) ||
        right.time - left.time ||
        left.hash.localeCompare(right.hash)
    );

  const days = new Map<string, string[]>();

  for (const entry of entries) {
    const lines = days.get(entry.day) ?? [];
    lines.push(entry.line);
    days.set(entry.day, lines);
  }

  const note =
    unavailable ??
    (days.size === 0
      ? "No content history was available when this build ran."
      : undefined);

  return [
    "# Change log",
    "",
    "Content changes by commit date, newest first. Generated from git history at build time; merge commits are omitted.",
    "",
    ...(note === undefined
      ? [...days].flatMap(([day, lines]) => [`## ${day}`, "", ...lines, ""])
      : [note]),
  ].join("\n");
};

export const readDailyLog = Effect.fn("readDailyLog")(
  function* readHistory(root: string, pages: readonly LogPage[]) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const shallow = yield* spawner.string(
      ChildProcess.make("git", ["rev-parse", "--is-shallow-repository"], {
        cwd: root,
      })
    );

    if (shallow.trim() === "true") {
      return dailyLogMarkdown(
        "",
        pages,
        "Content history is unavailable: this build has a shallow checkout. Build from a full git checkout (fetch-depth: 0) to populate the log."
      );
    }

    if (shallow.trim() !== "false") {
      return dailyLogMarkdown(
        "",
        pages,
        "Content history is unavailable: git or its history could not be read in this build. Build from a full git checkout to populate the log."
      );
    }

    const history = yield* spawner.string(
      ChildProcess.make("git", historyArgs, { cwd: root })
    );

    return dailyLogMarkdown(history, pages);
  },
  Effect.orElseSucceed(() =>
    dailyLogMarkdown(
      "",
      [],
      "Content history is unavailable: git or its history could not be read in this build. Build from a full git checkout to populate the log."
    )
  )
);
