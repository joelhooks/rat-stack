import { Schema } from "effect";

export const stageWidth = 300;

export const stageHeight = 180;

export const targetIds = [
  "top-left",
  "top",
  "top-right",
  "left",
  "centre",
  "right",
  "bottom-left",
  "bottom",
  "bottom-right",
] as const;

export const TargetId = Schema.Literals(targetIds);

export type TargetIdValue = typeof TargetId.Type;

const columns = [40, 150, 260] as const;

const rows = [30, 90, 150] as const;

export const targetPoint = (id: TargetIdValue) => {
  const index = targetIds.indexOf(id);

  return {
    x: columns[index % 3] ?? columns[1],
    y: rows[Math.floor(index / 3)] ?? rows[1],
  };
};

export const galleryDuration = 2400;

export const chaseDuration = 700;

export const chaseEasing = "cubicInOut";
