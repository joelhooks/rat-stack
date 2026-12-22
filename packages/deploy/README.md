# Deploy driver

`@rat-stack/deploy` plans, applies, checks and rolls back rat-stack's production Stack. It is an operator tool that runs on a trusted machine. No Worker imports it and it declares no cloud resources.

| Root command | What it does |
| --- | --- |
| `pnpm deploy:plan --profile <profile>` | Reads and classifies the production plan without applying it |
| `pnpm deploy:prod --profile <profile> --yes` | Applies the plan, checks the live site and starts the post-deploy watch |
| `pnpm deploy:rollback --profile <profile> --yes` | Restores the Worker versions from the last apply receipt |
| `pnpm state:copy` | Copies named stacks into an empty Alchemy state store |

Each root command builds first through `scripts/deploy-build.ts`, then runs `dist/cli.js` from `apps/infra`. `deployPlan`, `deployProd`, `deployRollback` and `stateCopy` are capabilities. Applying and rolling back need approval.

The driver writes receipts to `.rat/deploy/<profile>/`. They record versions and refusal reasons. Checks return verdicts from [`@rat-stack/check-harness`](../check-harness/README.md).

The [ship reference](../../skills/ship/references/project.md) owns the procedure, exit codes and recovery steps. Read it before a deploy.

## Check

Run `pnpm --filter @rat-stack/deploy test`. The tests use fakes and local Workers. They do not deploy.

## Remove it

This is operator tooling, so it has no entry in the cartridge catalog. To drop it, remove the four root scripts above, `scripts/deploy-build.ts` and this package, then update the ship reference. Deploy with `pnpm infra:plan` and `pnpm infra:deploy` instead. You lose plan classification, live checks and automatic rollback. Keep the receipts until you no longer need their rollback versions.
