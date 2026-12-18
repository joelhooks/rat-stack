# Learner feedback

A learner signs in on their phone and approves or denies a device code. Approval lets an agent leave feedback on learn cards. Only the private `LearnFeedbackAuth` Worker runs Better Auth and writes the learner's feedback to D1. Mischief forwards requests over a private Fetch service binding.

The site imports this package once in `apps/site/src/learn-feedback.ts`. The main Stack provides `feedbackStack` through that seam. Mischief yields `feedbackInfrastructure`. With `AUTH_ENABLED=true`, the authenticated HTTP, MCP and execute lists include `learnFeedbackStart`, `learnFeedbackPoll` and `learnFeedback`. The private author API has no public route. Preview still declares only Website and RpcBackend.

Anonymous `send_feedback` goes to the private Catalog inbox over its own service binding. It stays available over HTTP and MCP in both modes. Keep `apps/site/src/agent-feedback` and the Catalog binding when removing learner sign-in.

## Disable access

Set `AUTH_ENABLED=false` or leave it unset. The Stack omits the Worker, its migration and its Fetch binding. Mischief uses the public capability list and the unauthenticated author. The installed cartridge still declares all three resources under the `LearnFeedbackAuth/` namespace in every stage.

- `LearnFeedback-d1-schema` describes the Drizzle schema.
- `LearnFeedback-d1` holds accounts, device grants and learner feedback.
- `LearnFeedbackSecret` supplies the Better Auth secret.

Production sets the removal policy to retain for all three. Other stages use destroy on removal. Disabling access keeps the declarations in both cases.

## Remove the cartridge

Replace `apps/site/src/learn-feedback.ts` with the following export.

```ts
export * from "./learn-feedback-off.ts";
```

1. Delete the enabled integration suite `apps/site/test/feedback-auth.test.ts`. Remove `@rat-stack/learn-feedback` from site dependencies and the test-only `@rat-stack/auth` from site devDependencies.
2. Delete `packages/learn-feedback`. Keep the Stack provider and startup report wired to the seam. The fallback provides an empty Layer and no private Worker entry.
3. Remove the `packages/learn-feedback/vitest.config.ts` entry from `tools/oxlint/landmines/baseline.json`. Record the disposition of the D1 database and secret for each stage in `.brain/data/retention-policy.json`. Update the L6 vendor swap references in `SPEC.md` and the database system page.
4. Run `pnpm install`, `pnpm git-snapshot` and `pnpm turbo run check test build --summarize`. The removal tests exercise the public routes and anonymous Catalog inbox and plant an import that must fail typechecking.

Removing the package drops the declarations. Check the plan and verify backups and secret recovery before any deployment. Keep the existing deployment until the owner approves any deletion or replacement. Removing the code does not erase retained data.
