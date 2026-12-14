import type { DeployReport } from "./contracts.js";

const shellArgument = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export const recoveryHint = (report: DeployReport) =>
  report.rollbackReceipt === undefined ||
  report.rollback?.outcome === "rolled-back"
    ? undefined
    : `Recovery requires approval: pnpm deploy:rollback --profile ${shellArgument(report.profile)} --receipt ${shellArgument(report.rollbackReceipt)} --yes`;
