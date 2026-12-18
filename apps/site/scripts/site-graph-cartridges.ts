import { repository, sourceUrl } from "./cartridges.ts";
import type { Cartridge } from "./cartridges.ts";
import { origin } from "./site-graph-builder.ts";
import type { Builder } from "./site-graph-builder.ts";

export const collectCartridges = (
  graph: Builder,
  entries: readonly Cartridge[]
) => {
  for (const { sourcePath, slug, name, job, systems, pin } of entries) {
    const routePath = `/cartridges#${slug}`;

    const id = graph.add({
      id: `cartridge:${slug}`,
      kind: "cartridge",
      label: name,
      url: origin + routePath,
      routePath,
    });

    const evidence = {
      sourcePath,
      locator: "ratStack.cartridge",
      label: name,
      url: sourceUrl(sourcePath),
      basis: "Workspace cartridge declaration",
      excerpt: job,
    };

    graph.connect("/cartridges", id, "lists", evidence);
    graph.connect(id, "/lore/cartridges", "explained-by", evidence);

    for (const system of systems ?? []) {
      graph.connect(id, `/systems/${system}`, "explained-by", {
        ...evidence,
        locator: "ratStack.cartridge.systems",
      });
    }

    const connect = (
      kind: "package" | "repo",
      label: string,
      url: string,
      locator: string
    ) => {
      const target = `${kind}:${label}`;

      if (!graph.resolve(target)) {
        graph.add({ kind, id: target, label, url });
      }

      graph.connect(id, target, kind === "repo" ? "repository" : "package", {
        ...evidence,
        locator,
      });
    };

    connect("package", name, evidence.url, "name");
    connect(
      "repo",
      repository,
      `https://github.com/${repository}`,
      "ratStack.cartridge"
    );

    if (pin?.repo !== undefined) {
      const locator = `dependencies.${pin.name}`;
      connect("package", pin.name, pin.url, locator);
      connect("repo", pin.repo, `https://github.com/${pin.repo}`, locator);
    }
  }
};
