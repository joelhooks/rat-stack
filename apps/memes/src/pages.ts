import { ImageState } from "@rat-stack/memes/template";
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
    `<h1>Meme template catalog</h1><p>Caption guides and base image references. <a href="/llms.txt">Agent guide</a></p>
<ul>${entries.map(({ id, name }) => `<li><a href="/t/${id}">${escapeHtml(name)}</a></li>`).join("")}</ul>
${next === null ? "" : `<p><a href="/?after=${next}">Next page</a></p>`}`
  );

export const agentGuide = (
  { entries, next }: typeof TemplatePage.Type,
  toolNames: readonly string[]
) =>
  `# Meme template catalog\n\n> Caption guides and base image references. This service does not generate images.\n\nMCP: /mcp. Resolve imageUrl against this Worker’s origin. When imageRequiresToken is true, send the read bearer token only to this origin. Pending images have no URL; see sourceUrl.\n\n## MCP tools\n\n${toolNames.map((name) => `- \`${name}\``).join("\n")}\n\n${entries.map(({ id, name }) => `- [${escapeMarkdown(name)}](/t/${id}.md)`).join("\n")}\n${next === null ? "" : `\n[More templates](/llms.txt?after=${next})\n`}`;

const templateSections = ({ template }: typeof TemplateDetail.Type) => ({
  title: template.name,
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
      title: "Image rights",
      lines: [
        `Rights holder: ${template.rightsHolder}`,
        `Licence: ${template.licence}`,
        `Rights status: ${template.rightsStatus}`,
        `Reviewed: ${template.reviewedAt ?? "Not reviewed under the current rights policy"}`,
        `Takedown status: ${template.takedownStatus}`,
        `Permission evidence: ${template.permissionEvidence ?? "None recorded"}`,
      ],
    },
  ],
});

const imageNotice = ({
  template,
  imageRequiresToken,
}: typeof TemplateDetail.Type) => {
  if (template.takedownStatus === "removed") {
    return "Image removed. The caption guide remains available.";
  }

  if (ImageState.guards.Pending(template.image)) {
    return "Image pending. No base image is hosted yet.";
  }

  return imageRequiresToken
    ? "The base image requires a read bearer token."
    : "Base image available.";
};

export const templateHtml = (detail: typeof TemplateDetail.Type) => {
  const { title, sections, markdown } = templateSections(detail);
  const { imageUrl, imageRequiresToken, template } = detail;
  const { image } = template;

  const display =
    imageUrl !== null &&
    ImageState.guards.Available(image) &&
    !imageRequiresToken
      ? `<p><img src="${escapeHtml(imageUrl)}" alt="Blank base for ${escapeHtml(title)}" width="${image.asset.width}" height="${image.asset.height}" style="max-width:100%;height:auto"></p>`
      : "";

  return htmlDocument(
    title,
    `<p><a href="/">All templates</a> · <a href="${markdown}">Markdown</a> · <a href="/takedown">Request a takedown</a></p>
<h1>${escapeHtml(title)}</h1><p>${imageNotice(detail)} <a href="${escapeHtml(template.sourceUrl)}">Image source</a></p>${display}
${sections.map((section) => `<h2>${section.title}</h2><ul>${section.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`).join("\n")}`
  );
};

export const templateMarkdown = (detail: typeof TemplateDetail.Type) => {
  const { title, sections } = templateSections(detail);
  const { imageUrl, template } = detail;
  const source = new URL(template.sourceUrl).href;

  const imageLink =
    imageUrl === null ? "" : ` [Base image endpoint](${imageUrl}).`;

  return `# ${escapeMarkdown(title)}\n\n${imageNotice(detail)}${imageLink} [Image source](<${source}>). [Request a takedown](/takedown).\n\n${sections.map((section) => `## ${section.title}\n\n${section.lines.map((line) => `- ${escapeMarkdown(line)}`).join("\n")}\n`).join("\n")}`;
};

export const takedownHtml = htmlDocument(
  "Request an image takedown",
  `<h1>Request an image takedown</h1><p>Email <a href="mailto:memes-takedown@ratstack.sh">memes-takedown@ratstack.sh</a> with the template URL, the image or work it uses, your relationship to the rights holder, and a way to reach you. We can remove access to the image while keeping the caption guide.</p><p><a href="/">Back to the catalog</a></p>`
);
