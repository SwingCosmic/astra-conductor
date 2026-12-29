import type { BuiltinIconName } from "@astra-conductor/shared-ui";

export interface ToolDisplayMeta {
  label: string;
  icon: BuiltinIconName;
}

/**
 * 已知服务端工具与规划中的本地 / 协作工具展示元信息（含中文标签与线性图标）。
 */
const EXACT_TOOL_META: Record<string, ToolDisplayMeta> = {
  // 联网检索与网页读取
  web_search: { label: "联网搜索", icon: "search" },
  web_fetch: { label: "网页读取", icon: "globe" },
  web_extractor: { label: "网页读取", icon: "globe" },
  web_crawl: { label: "网页抓取", icon: "globe" },
  http_download: { label: "下载文件", icon: "download" },
  download: { label: "下载文件", icon: "download" },
  citations: { label: "引用来源", icon: "link" },

  // 图片与多模态媒体
  web_search_image: { label: "以文搜图", icon: "image-search" },
  image_search: { label: "以图搜图", icon: "image-search" },
  image_generation: { label: "图片生成", icon: "modality-image" },
  media_view: { label: "媒体查看", icon: "modality-image" },

  // 代码执行与终端命令
  code_execution: { label: "服务端代码执行", icon: "terminal" },
  code_interpreter: { label: "代码解释器", icon: "terminal" },
  execute_code: { label: "代码执行", icon: "terminal" },
  terminal: { label: "终端命令", icon: "terminal" },
  shell: { label: "终端命令", icon: "terminal" },
  bash: { label: "终端命令", icon: "terminal" },
  powershell: { label: "终端命令", icon: "terminal" },
  run_command: { label: "执行命令", icon: "terminal" },

  // 文件读写、编辑与目录检索（含尚未实现的本地文件工具）
  file_read: { label: "读取文件", icon: "modality-file" },
  read_file: { label: "读取文件", icon: "modality-file" },
  view_file: { label: "读取文件", icon: "modality-file" },
  file_edit: { label: "编辑文件", icon: "edit" },
  edit_file: { label: "编辑文件", icon: "edit" },
  patch_file: { label: "应用补丁", icon: "edit" },
  apply_patch: { label: "应用补丁", icon: "edit" },
  replace_file: { label: "替换文件", icon: "edit" },
  write_file: { label: "写入文件", icon: "edit" },
  create_file: { label: "创建文件", icon: "edit" },
  delete_file: { label: "删除文件", icon: "trash" },
  remove_file: { label: "删除文件", icon: "trash" },
  file_search: { label: "文件搜索", icon: "file-search" },
  search_files: { label: "文件搜索", icon: "file-search" },
  find_files: { label: "查找文件", icon: "file-search" },
  grep: { label: "代码检索", icon: "file-search" },
  glob: { label: "路径匹配", icon: "file-search" },
  list_dir: { label: "浏览目录", icon: "folder-open" },
  list_files: { label: "浏览目录", icon: "folder-open" },

  // Git 版本控制
  git: { label: "Git 操作", icon: "git-branch" },
  git_status: { label: "Git 状态", icon: "git-branch" },
  git_diff: { label: "Git 差异", icon: "git-branch" },
  git_commit: { label: "Git 提交", icon: "git-branch" },
  git_log: { label: "Git 日志", icon: "git-branch" },

  // 协作、会话、记忆与计划
  subagent: { label: "子代理任务", icon: "users" },
  dispatch: { label: "派发任务", icon: "users" },
  delegate: { label: "委派子任务", icon: "users" },
  agent: { label: "子代理任务", icon: "users" },
  conversation_send: { label: "发送消息", icon: "chat" },
  conversation_read: { label: "读取消息", icon: "chat" },
  memory_read: { label: "读取记忆", icon: "book" },
  memory_write: { label: "写入记忆", icon: "book" },
  skill_read: { label: "读取技能", icon: "book" },
  skill_edit: { label: "编辑技能", icon: "book" },
  todo_write: { label: "更新待办", icon: "list-checks" },
  todo_read: { label: "查看待办", icon: "list-checks" },
  plan_update: { label: "更新计划", icon: "list-checks" },

  // 通用与 MCP 兜底
  mcp_call: { label: "MCP 工具", icon: "wrench" },
  server_tool: { label: "服务端工具", icon: "wrench" },
};

function inferToolIcon(normalized: string): BuiltinIconName {
  if (normalized.startsWith("git") || normalized.includes("_git")) return "git-branch";
  if (
    normalized.includes("edit") ||
    normalized.includes("patch") ||
    normalized.includes("write") ||
    normalized.includes("replace")
  ) {
    return "edit";
  }
  if (normalized.includes("delete") || normalized.includes("remove")) return "trash";
  if (normalized.includes("image_search") || normalized.includes("search_image")) {
    return "image-search";
  }
  if (
    normalized.includes("image") ||
    normalized.includes("media") ||
    normalized.includes("screenshot")
  ) {
    return "modality-image";
  }
  if (
    normalized.includes("file_search") ||
    normalized.includes("grep") ||
    normalized.includes("glob") ||
    normalized.includes("find_")
  ) {
    return "file-search";
  }
  if (normalized.includes("dir") || normalized.includes("folder")) return "folder-open";
  if (
    normalized.includes("read") ||
    normalized.includes("view") ||
    normalized.includes("file")
  ) {
    return "modality-file";
  }
  if (
    normalized.includes("term") ||
    normalized.includes("shell") ||
    normalized.includes("bash") ||
    normalized.includes("exec") ||
    normalized.includes("code") ||
    normalized.includes("command")
  ) {
    return "terminal";
  }
  if (normalized.includes("download")) return "download";
  if (normalized.includes("search")) return "search";
  if (
    normalized.includes("web") ||
    normalized.includes("fetch") ||
    normalized.includes("browser") ||
    normalized.includes("http")
  ) {
    return "globe";
  }
  if (
    normalized.includes("agent") ||
    normalized.includes("dispatch") ||
    normalized.includes("delegate")
  ) {
    return "users";
  }
  if (normalized.includes("conversation") || normalized.includes("message"))
    return "chat";
  if (normalized.includes("memory") || normalized.includes("skill")) return "book";
  if (
    normalized.includes("todo") ||
    normalized.includes("plan") ||
    normalized.includes("task")
  ) {
    return "list-checks";
  }
  if (normalized.includes("citation") || normalized.includes("link")) return "link";
  return "wrench";
}

export function resolveToolMeta(name: string): ToolDisplayMeta {
  const normalized = name.trim().toLowerCase();
  if (Object.hasOwn(EXACT_TOOL_META, normalized)) {
    return EXACT_TOOL_META[normalized]!;
  }
  return {
    label: name || "工具调用",
    icon: inferToolIcon(normalized),
  };
}
