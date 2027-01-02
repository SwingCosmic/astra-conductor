/**
 * 共用线性 SVG 图标定义（24×24 网格，1.75px 圆头描边）。
 */
export interface IconDefinition {
  viewBox?: string;
  paths?: readonly string[];
  circles?: readonly { cx: number; cy: number; r: number }[];
  rects?: readonly { x: number; y: number; width: number; height: number; rx?: number }[];
  lines?: readonly { x1: number; y1: number; x2: number; y2: number }[];
  polylines?: readonly string[];
}

export type BuiltinIconName =
  | "alert-circle"
  | "arrow-right"
  | "arrow-up"
  | "arrow-up-down"
  | "book"
  | "chat"
  | "check"
  | "chevron-down"
  | "chevron-right"
  | "close"
  | "credentials"
  | "download"
  | "edit"
  | "file-search"
  | "filter"
  | "folder-open"
  | "git-branch"
  | "globe"
  | "image-search"
  | "info"
  | "link"
  | "list-checks"
  | "loader"
  | "menu"
  | "mic"
  | "modality-audio"
  | "modality-choice"
  | "modality-file"
  | "modality-image"
  | "modality-scores"
  | "modality-text"
  | "modality-vector"
  | "modality-video"
  | "models"
  | "moon"
  | "more"
  | "music"
  | "panel-left"
  | "plus"
  | "providers"
  | "question"
  | "refresh"
  | "rotate-ccw"
  | "search"
  | "server"
  | "settings"
  | "sparkles"
  | "stop"
  | "sun"
  | "sun-moon"
  | "terminal"
  | "trash"
  | "usage"
  | "user"
  | "users"
  | "wrench";

export type IconName = BuiltinIconName | (string & {});
