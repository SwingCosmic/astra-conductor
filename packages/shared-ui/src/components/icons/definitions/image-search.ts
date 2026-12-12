import type { IconDefinition } from "../types";

/** 图像识别模型：图片加放大镜 */
export default {
  paths: [
    "M11.5 20H5.5A2.5 2.5 0 0 1 3 17.5v-12A2.5 2.5 0 0 1 5.5 3h12A2.5 2.5 0 0 1 20 5.5V10",
    "M3.5 16.5 8 12a1.6 1.6 0 0 1 2.3 0l1.4 1.4",
    "m19 19 2.5 2.5",
  ],
  circles: [
    { cx: 8, cy: 8, r: 1.6 },
    { cx: 16.5, cy: 16.5, r: 3.5 },
  ],
} satisfies IconDefinition;
