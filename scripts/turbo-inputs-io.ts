export { execFileSync, spawnSync } from "node:child_process";

export {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";

export { default as os } from "node:os";

export { default as path } from "node:path";

export { fileURLToPath, pathToFileURL } from "node:url";
