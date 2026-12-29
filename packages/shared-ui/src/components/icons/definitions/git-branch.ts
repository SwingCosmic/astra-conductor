import type { IconDefinition } from "../types";

export default {
  circles: [
    { cx: 6, cy: 6, r: 2.5 },
    { cx: 18, cy: 6, r: 2.5 },
    { cx: 6, cy: 18, r: 2.5 },
  ],
  lines: [{ x1: 6, y1: 8.5, x2: 6, y2: 15.5 }],
  paths: ["M18 8.5a6.5 6.5 0 0 1-6.5 6.5H6"],
} satisfies IconDefinition;
