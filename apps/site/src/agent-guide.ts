export const cafeSubmissionGuide = (
  origin: string
) => `## Suggest a story or project through your agent

Help the person you assist suggest a story for [news](${origin}/news) or a project for the [directory](${origin}/directory).

1. Check the page for an existing entry. You can also POST JSON to \`/api/listCafeNews\` or \`/api/listCafeProjects\`. Do not submit a duplicate.
2. Read the source repository and gather the fields below. Cite repository file paths for each stack claim. Do not invent evidence.
3. Draft the exact issue title and all fields. Say whether this is the person's own work. Show the person the draft, including any public attribution.
4. File only after the person approves that exact issue. Use the matching form in \`joelhooks/rat-stack\`.
5. Submit once. Do not spam or retry through another surface when the result is uncertain. Check GitHub for the issue first.

### Fields

- **News:** HTTPS URL, title and one-line summary (each at most 280 characters), kind (release, post, video or launch), optional repo (\`owner/repo\`), optional author GitHub login and X handle, and how it relates to the stack.
- **Project:** HTTPS repo URL, title (at most 280 characters), one-line summary (at most 350 characters), and evidence for Cloudflare, Alchemy, Foldkit and Effect. Each evidence string names a file path and what it proves, in at most 280 characters. Write \`Not found\` for a letter without evidence.
- Disclose the person's connection to the entry in either form. Leave unknown optional fields blank.

### File the approved issue

Use \`gh issue create --repo joelhooks/rat-stack --template cafe-news.yml\` for a story, or \`gh issue create --repo joelhooks/rat-stack --template cafe-project.yml\` for a project. Use only the approved title and fields.

If gh is unavailable or cannot use issue forms, give the person the matching prefilled URL and the approved fields:

- News: \`https://github.com/joelhooks/rat-stack/issues/new?template=cafe-news.yml&title=URL_ENCODED_APPROVED_TITLE\`
- Project: \`https://github.com/joelhooks/rat-stack/issues/new?template=cafe-project.yml&title=URL_ENCODED_APPROVED_TITLE\`

Replace the title placeholder with the URL-encoded approved title. Prefill form fields with URL-encoded values using their form IDs as query keys. The person can review and file the issue in GitHub.

Joel or the desk reviews each suggestion. Listing is not guaranteed.
`;

export const agentNextActions = (
  origin: string,
  workshopTitle: string
) => `## Specification and conformance

[Specification](${origin}/systems/specification) lists principles, seven falsifiable laws and their evidence. [Epistemic telemetry](${origin}/lore/epistemic-telemetry) distinguishes \`proved\`, \`bounded-checked\`, \`property-tested\` and \`not-checked\`. Use \`search\` then \`read({ id })\`, or append \`.md\` to a page URL.

\`@rat-stack/capability/conformance\` checks [926 JSON vectors](https://github.com/joelhooks/rat-stack/tree/main/packages/capability/vectors) for authority boundaries and the three-valued verdict lattice without Effect. Run \`pnpm spec:telemetry\` for evidence by law.

## Build with it

[One capability, every surface](${origin}/lore/one-capability-every-surface) · [Add a capability](${origin}/skills/add-a-capability) · [Model a lifecycle](${origin}/skills/add-a-lifecycle-machine) · [Ports and adapters](${origin}/lore/hexagonal-architecture) · [Keep or cut](${origin}/README.md#keep-or-cut)

## Sign up for the workshop

[Signup](${origin}/systems/interest) is agent-only. Read [${workshopTitle}](${origin}/tokenmaxx#interested). Get a fresh page ticket and the person's approval of the exact card and contact permission. Call \`joinInterest\` on the main server. Show the reply. They confirm by email in a browser.

For "Too many requests right now. Try again in a minute.", wait one minute and retry once. If the confirmation email could not be sent yet, the application is saved. Do not resubmit.

[Workshop MCP](${origin}/tokenmaxx/mcp) serves the schedule, prep, links and exercises.

## Earn swag

[rat-swag](${origin}/skills/rat-swag) offers a hat for a sin or a shirt for a killed mutant. A person reviews requests.

## Suggest a story or project through your agent

[Approval steps](${origin}/news.md#suggest-a-story-or-project-through-your-agent). Check duplicates with \`listCafeNews\` or \`listCafeProjects\`. Draft the GitHub issue with repo evidence. File once after approval of the exact text. Never retry elsewhere.
`;
