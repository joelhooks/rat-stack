# Warm check

This development-only cartridge keeps one patched `tsc` running per checkout. Agents use it to type-check an edit and to read the exact declarations that are installed. `pnpm check` is still the gate.

The CLI offers four read-only tools, and only with `--devtools`:

- `check_types` checks a file, the files git reports as changed, or a whole project. It returns TypeScript and Effect diagnostics.
- `find_symbol` lists the installed modules that export a name.
- `read_symbol` returns one declaration in full, with its JSDoc, stability, version and `path:line`.
- `warm_status` reports the compiler version, memory, uptime and why checks are cold. It starts nothing.

```sh
node apps/cli/dist/cli.js mcp --devtools
```

## What an answer means

`source` says how the answer was made. `warm` came from the running compiler after its view of every source file was compared with disk. `cold` came from a fresh `tsc` run. A check that cannot finish fails with `CheckerUnavailable`; it never returns an empty list.

- Diagnostics cover the target project's own files. A warning in a sibling workspace belongs to that workspace's check. In a cold run, a syntax error elsewhere is also reported, because it stops `tsc` from checking the target.
- `file` and `changed` check only those files. An edit can break a file that imports it, so finish with `project`.
- `unchecked` lists changed files that no `tsconfig.json` includes.
- `find_symbol` sets `complete` to false, with a reason, when it could not search everything.

## Guards against a false clean result

- **Compiler.** Warm mode needs `+effect-tsgo` in the compiler version. It then plants a floating Effect in a scratch project and must see `TS377001` from both the language server and a snapshot. If either fails, checks run cold and `effect-tsgo diagnostics` supplies the Effect errors.
- **Stale snapshots.** Edits and snapshots reach the compiler on different channels, so a snapshot can overtake an edit and report the old, clean file. Each check sends the changes on disk, then pulls diagnostics on the same channel, and only then takes a snapshot. The API client also keeps old source text, so that cache is cleared first.
- **Disk comparison.** After each check, the compiler's text for every source file in the program must equal the file on disk. A mismatch is retried once, then the check runs cold.
- **Fingerprint.** The lockfile, manifests, tsconfigs and compiler binary are hashed before each check. A change restarts the compiler.

## The process

The first call starts one server process for the checkout. It listens on a `0600` Unix socket in a `0700` folder under `$XDG_RUNTIME_DIR/rat-warm-check/`, or under a per-user folder in `$TMPDIR` when that variable is unset. The folder name is a digest of the checkout's real path. A runtime folder that other users can open is refused.

The server records its PID and start time. `stopWarmCheck` signals that PID only when the start time still matches. The server exits after ten minutes without a call, and stops a compiler that passes 4 GB of memory after it answers. Warnings go to `log` in the same folder.

Linux and macOS are supported.

## Turn it off

To keep the tools but run no process, change `apps/cli/src/warm-check.ts` to use the disabled layer. Each call then fails with `WarmCheckDisabled`, and `warm_status` reports `unavailable`.

```js
export {
  disabledWarmCheckLayer as warmCheckLayer,
  warmCheckCapabilities,
} from "@rat-stack/warm-check/off";
```

## Remove the cartridge

Only `apps/cli/src/warm-check.ts` imports this package. Replace that file:

```ts
import { Layer } from "effect";

export const warmCheckCapabilities = [] as const;

export const warmCheckLayer = Layer.empty;
```

Then:

1. Remove `@rat-stack/warm-check` from `apps/cli/package.json`.
2. Remove the `warm-check` entry from `cliCartridges` in `scripts/cartridge-seams.ts`, with its lint messages and tests.
3. Delete `packages/warm-check` and run `pnpm install`.

No state is kept. A running server exits on its own after ten idle minutes, and removes its socket and record.
