import type { TemplateDetail, TemplatePage } from "@rat-stack/memes/template";

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const escapeMarkdown = (value: string) =>
  escapeHtml(value)
    .replaceAll(/[\\`*_{}[\]()#+.!|~-]/gu, "\\$&")
    .replaceAll(/\s+/gu, " ");

const htmlDocument = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><main>${body}</main></html>`;

export const indexHtml = ({ entries, next }: typeof TemplatePage.Type) =>
  htmlDocument(
    "Meme template catalog",
    `<h1>Meme template catalog</h1><p>Blank base images and caption guides. <a href="/llms.txt">Agent guide</a></p>
<ul>${entries.map(({ id, name }) => `<li><a href="/t/${id}">${escapeHtml(name)}</a></li>`).join("")}</ul>
${next === null ? "" : `<p><a href="/?after=${next}">Next page</a></p>`}`
  );

export const agentGuide = (
  { entries, next }: typeof TemplatePage.Type,
  toolNames: readonly string[]
) =>
  `# Meme template catalog\n\n> Blank base images and caption guides. This service does not generate images.\n\nMCP: /mcp. Resolve image URLs against this Worker’s origin.\n\n## MCP tools\n\n${toolNames.map((name) => `- \`${name}\``).join("\n")}\n\n${entries.map(({ id, name }) => `- [${escapeMarkdown(name)}](/t/${id}.md)`).join("\n")}\n${next === null ? "" : `\n[More templates](/llms.txt?after=${next})\n`}`;

const templateSections = ({
  template,
  imageUrl,
}: typeof TemplateDetail.Type) => ({
  title: template.name,
  image: imageUrl,
  width: template.image.width,
  height: template.image.height,
  markdown: `/t/${template.id}.md`,
  sections: [
    { title: "Aliases", lines: template.aliases },
    {
      title: "Caption zones",
      lines: template.zones.map(
        ({ id, role, x, y, w, h, maxLines, alignment }) =>
          `${id}: ${role} (x=${x}, y=${y}, w=${w}, h=${h}; ${maxLines} lines max; ${alignment})`
      ),
    },
    { title: "Caption grammar", lines: [template.grammar] },
    { title: "Comedic rules", lines: template.rules },
    {
      title: "Examples",
      lines: template.examples.map(
        ({ captions, why }) =>
          `${captions.map(({ zone, text }) => `${zone}: ${text}`).join(" / ")} — ${why}`
      ),
    },
    {
      title: "Image source",
      lines: [
        template.source.kind,
        template.source.originalUrl,
        template.source.rightsHolder,
        template.source.licenseOrStance,
        `Hosting risk: ${template.source.hostingRisk}`,
        template.source.note,
        `SHA-256: ${template.image.sha256}`,
      ],
    },
  ],
});

export const templateHtml = (detail: typeof TemplateDetail.Type) => {
  const { title, image, width, height, sections, markdown } =
    templateSections(detail);

  return htmlDocument(
    title,
    `<p><a href="/">All templates</a> · <a href="${markdown}">Markdown</a></p>
<h1>${escapeHtml(title)}</h1><p><img src="${image}" alt="Blank base for ${escapeHtml(title)}" width="${width}" height="${height}" style="max-width:100%;height:auto"></p>
${sections.map((section) => `<h2>${section.title}</h2><ul>${section.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`).join("\n")}`
  );
};

export const templateMarkdown = (detail: typeof TemplateDetail.Type) => {
  const { title, image, width, height, sections } = templateSections(detail);

  return `# ${escapeMarkdown(title)}\n\n[Blank base image](${image}) (${width} × ${height})\n\n${sections.map((section) => `## ${section.title}\n\n${section.lines.map((line) => `- ${escapeMarkdown(line)}`).join("\n")}\n`).join("\n")}`;
};
