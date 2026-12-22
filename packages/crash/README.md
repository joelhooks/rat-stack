# Private crash archive

Mischief sends Cloudflare tail batches to the private `MischiefCrashTail` Worker. Its listener validates each batch and projects failed traces and background exceptions into redacted crash records. The R2 adapter writes each record to `MischiefCrashBucket` under `crashes/YYYY-MM-DD/<uuid>.json`. Treat the objects as private even after redaction. The tail has no workers.dev endpoint, invocation logs or traces.

## Wire the cartridge

Add `@rat-stack/crash` as a workspace dependency of `apps/site`. Give `apps/site/src/crash.ts` this single export.

```ts
export { CrashTail, crashTailConsumers } from "@rat-stack/crash/site";
```

Import `crashTailConsumers` from `./crash.js` in the producer and set `tailConsumers: yield* crashTailConsumers` in its Worker props. The Stack in `apps/infra/alchemy.run.ts` already yields Mischief. That declares the tail once and binds its R2 writer. A Stack that needs the Worker directly can yield `CrashTail` through the same seam. Keep both resource IDs unchanged across upgrades.

The package root exports the schemas, capture logic and archive service. The `/r2` entry exports the bucket and archive layers. To disable capture while the package is installed, change the seam to re-export from `@rat-stack/crash/off`.

## Remove the cartridge

Replace all of `apps/site/src/crash.ts` with this line.

```ts
export { CrashTail, crashTailConsumers } from "@rat-stack/core/crash-off";
```

1. Remove the dependency from `apps/site/package.json` and delete `packages/crash`. Leave Mischief and the Stack unchanged. Both off entries return an empty consumer list and make `yield* CrashTail` a no-op.
2. Update the package inventory, analytics documentation and ship checks. Run `pnpm install`, `pnpm git-snapshot` and `pnpm turbo run check test build --summarize`.
3. Review the Alchemy plan for the target stage before deployment. Both off entries detach the consumer and omit its Worker and bucket. In `prod`, the bucket's retention policy preserves existing objects. Stop if the plan would delete production data. Other stages can lose the bucket and its contents. Export any needed records before applying. Deleting retained production data requires a separate approved operation and verification.

## Check

Run `pnpm --filter @rat-stack/crash test` for redaction, archive writes and Alchemy tail dispatch. The core cartridge removal suite compiles the site with the fallback above and no crash package link, then checks that a direct import fails with TS2307. The site removal suite runs the site and CLI without the package. Only a stored failed trace after deployment confirms Cloudflare delivery.
