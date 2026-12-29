import type { ReplyDelta } from "../../services/native-chat-reply.js";

export interface ChatReplayEvent {
  /** 流式回放时相对上一事件的播放间隔（毫秒）。 */
  delayMs: number;
  /** 一键静态渲染最终态时的模拟区间推进耗时（毫秒）；缺省按 delayMs 计算。 */
  simStepMs?: number;
  delta?: ReplyDelta;
  /** 标记本轮回放结束。 */
  done?: boolean;
  /** 结束态状态说明。 */
  notice?: string;
}

export interface ChatReplayPreset {
  id: string;
  label: string;
  prompt: string;
  meta: {
    modelDisplayName: string;
    providerDisplayName: string;
    accountDisplayName: string;
    endpointLabel: string;
    thinkingSummary: string | null;
  };
  events: readonly ChatReplayEvent[];
}

/**
 * 数据回放仅在开发模式、Vitest 测试模式或显式开启开发环境变量时可用；
 * 正式构建与安装包不会暴露回放入口。
 */
export function isChatReplayEnabled(): boolean {
  return (
    Boolean(import.meta.env.DEV) ||
    import.meta.env.MODE === "test" ||
    import.meta.env.VITE_ENABLE_CHAT_REPLAY === "1"
  );
}

export const CHAT_REPLAY_PRESETS: readonly ChatReplayPreset[] = [
  {
    id: "multi-stage",
    label: "多步检索 + 分段正文",
    prompt: "帮我调研 Node.js 24 内置 TypeScript 支持变化，并汇总面向本仓库的升级清单。",
    meta: {
      modelDisplayName: "回放示例 · GPT-5",
      providerDisplayName: "OpenAI",
      accountDisplayName: "Replay Fixture",
      endpointLabel: "OpenAI Responses",
      thinkingSummary: "思考 High",
    },
    events: [
      {
        delayMs: 0,
        simStepMs: 0,
        delta: {
          key: "0-r1",
          kind: "reasoning",
          delta: "先联网搜索 Node.js 24 官方 Release Notes，核对内置 TypeScript 行为。",
        },
      },
      {
        delayMs: 1100,
        simStepMs: 4000,
        delta: {
          key: "0-r1",
          kind: "reasoning",
          delta: "\n重点确认 --experimental-strip-types 是否默认开启。",
        },
      },
      {
        delayMs: 700,
        simStepMs: 1000,
        delta: {
          key: "0-t1",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "web_search",
            state: "running",
            text: "Node.js 24 TypeScript type stripping release notes",
            sources: [],
          },
        },
      },
      {
        delayMs: 1000,
        simStepMs: 3000,
        delta: {
          key: "0-t1",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "web_search",
            state: "completed",
            text: "检索到 Node.js 24 官方发布说明与 TypeScript API 文档。",
            sources: [
              {
                title: "Node.js v24.0.0 Release Notes",
                url: "https://nodejs.org/en/blog/release/v24.0.0",
              },
              {
                title: "Running TypeScript Natively in Node.js",
                url: "https://nodejs.org/api/typescript.html",
              },
            ],
          },
        },
      },
      {
        delayMs: 600,
        simStepMs: 1000,
        delta: {
          key: "0-r2",
          kind: "reasoning",
          delta: "需要读取官方文档页核对非擦除语法与 erasableSyntaxOnly 细节。",
        },
      },
      {
        delayMs: 800,
        simStepMs: 2000,
        delta: {
          key: "0-t2",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "web_fetch",
            state: "running",
            text: "https://nodejs.org/api/typescript.html",
            sources: [],
          },
        },
      },
      {
        delayMs: 900,
        simStepMs: 2000,
        delta: {
          key: "0-t2",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "web_fetch",
            state: "completed",
            text: "确认 Type Stripping 默认启用，非擦除语法仍需 --experimental-transform-types。",
            sources: [
              {
                title: "Node.js API · Modules: TypeScript",
                url: "https://nodejs.org/api/typescript.html",
              },
            ],
          },
        },
      },
      {
        delayMs: 600,
        simStepMs: 1000,
        delta: {
          key: "0-m1",
          kind: "text",
          delta:
            "已核对官方文档，Node.js 24 默认启用 Type Stripping（详见 [Node.js 文档](https://nodejs.org/api/typescript.html)）。",
        },
      },
      {
        delayMs: 600,
        simStepMs: 1000,
        delta: {
          key: "0-m1",
          kind: "text",
          delta: "\n\n接下来运行代码解释器整理仓库升级清单。",
        },
      },
      {
        delayMs: 700,
        simStepMs: 1000,
        delta: {
          key: "0-r3",
          kind: "reasoning",
          delta: "结合 workspace 配置整理升级必查项。",
        },
      },
      {
        delayMs: 800,
        simStepMs: 2000,
        delta: {
          key: "0-t3",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "code_interpreter",
            state: "running",
            text: "summarize_upgrade_checklist()",
            sources: [],
          },
        },
      },
      {
        delayMs: 800,
        simStepMs: 2000,
        delta: {
          key: "0-t3",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "code_interpreter",
            state: "completed",
            text: "items=3 | verbatimModuleSyntax, native ABI rebuild, .ts imports",
            sources: [],
          },
        },
      },
      {
        delayMs: 700,
        simStepMs: 1000,
        delta: {
          key: "0-m2",
          kind: "text",
          delta:
            "升级检查清单已整理完成：\n- 校验 `verbatimModuleSyntax` 与纯类型导入\n- 确认 `better-sqlite3` 自动按目标 ABI 重建\n- 附带测试无效相对链接：[不存在页面](/missing/page)",
        },
      },
      {
        delayMs: 300,
        simStepMs: 0,
        done: true,
        notice: "搜索 1 次 · 网页读取 1 次 · 代码执行 1 次",
      },
    ],
  },
  {
    id: "long-duration",
    label: "长耗时自适应单位（分钟 / 小时）",
    prompt: "演示跨分钟、跨小时工作区间的「已工作」自适应单位展示。",
    meta: {
      modelDisplayName: "回放示例 · 长耗时",
      providerDisplayName: "Anthropic",
      accountDisplayName: "Replay Fixture",
      endpointLabel: "Anthropic Messages",
      thinkingSummary: "思考 Max",
    },
    events: [
      {
        delayMs: 0,
        simStepMs: 0,
        delta: {
          key: "0-lr1",
          kind: "reasoning",
          delta: "第一阶段执行跨包依赖分析与静态检查。",
        },
      },
      {
        delayMs: 500,
        simStepMs: 42_000,
        delta: {
          key: "0-lt1",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "code_execution",
            state: "completed",
            text: "扫描完成 6 个 workspace 包。",
            sources: [],
          },
        },
      },
      {
        delayMs: 500,
        simStepMs: 406_000,
        delta: {
          key: "0-lm1",
          kind: "text",
          delta: "第一阶段分析完成（上方折叠区间总耗时 **7分钟28秒**）。",
        },
      },
      {
        delayMs: 500,
        simStepMs: 0,
        delta: {
          key: "0-lr2",
          kind: "reasoning",
          delta: "第二阶段执行全量端到端验证与跨平台产物比对。",
        },
      },
      {
        delayMs: 500,
        simStepMs: 95_000,
        delta: {
          key: "0-lt2",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "terminal",
            state: "completed",
            text: "全部回归测试与打包产物校验通过。",
            sources: [],
          },
        },
      },
      {
        delayMs: 500,
        simStepMs: 13_945_000,
        delta: {
          key: "0-lm2",
          kind: "text",
          delta: "全量验证完成（上方第二段区间自动格式化为 **3小时54分钟**）。",
        },
      },
      { delayMs: 200, simStepMs: 0, done: true },
    ],
  },
  {
    id: "all-tool-icons",
    label: "全量工具图标预览（含文件编辑 / Git / 终端）",
    prompt: "展示当前及规划中的各类工具调用图标效果。",
    meta: {
      modelDisplayName: "回放示例 · 工具图标集",
      providerDisplayName: "OpenAI",
      accountDisplayName: "Replay Fixture",
      endpointLabel: "OpenAI Responses",
      thinkingSummary: null,
    },
    events: [
      {
        delayMs: 0,
        simStepMs: 0,
        delta: {
          key: "0-i-read",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "file_read",
            state: "completed",
            text: "apps/graph-agent/ui/src/pages/TestChatPage.vue",
            sources: [],
          },
        },
      },
      {
        delayMs: 300,
        simStepMs: 1000,
        delta: {
          key: "0-i-edit",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "file_edit",
            state: "completed",
            text: "已修改 2 处样式定义",
            sources: [],
          },
        },
      },
      {
        delayMs: 300,
        simStepMs: 1000,
        delta: {
          key: "0-i-search",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "file_search",
            state: "completed",
            text: "命中 4 处引用",
            sources: [],
          },
        },
      },
      {
        delayMs: 300,
        simStepMs: 1000,
        delta: {
          key: "0-i-git",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "git_diff",
            state: "completed",
            text: "3 files changed, +42 -12",
            sources: [],
          },
        },
      },
      {
        delayMs: 300,
        simStepMs: 1000,
        delta: {
          key: "0-i-term",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "terminal",
            state: "completed",
            text: "pnpm test -> 48 passed",
            sources: [],
          },
        },
      },
      {
        delayMs: 300,
        simStepMs: 1000,
        delta: {
          key: "0-i-sub",
          kind: "server-tool",
          activity: {
            kind: "server-tool",
            name: "subagent",
            state: "completed",
            text: "子代理已完成 UI 核对",
            sources: [],
          },
        },
      },
      {
        delayMs: 300,
        simStepMs: 1000,
        delta: {
          key: "0-i-msg",
          kind: "text",
          delta:
            "已依次演示读取文件、编辑文件、文件搜索、Git 差异、终端命令与子代理任务的图标与折叠展示。",
        },
      },
      { delayMs: 200, simStepMs: 0, done: true },
    ],
  },
  {
    id: "code-math",
    label: "流式代码与数学公式",
    prompt: "用 TypeScript 计算直角三角形的斜边，并说明公式。",
    meta: {
      modelDisplayName: "回放示例 · GPT-5",
      providerDisplayName: "OpenAI",
      accountDisplayName: "Replay Fixture",
      endpointLabel: "OpenAI Responses",
      thinkingSummary: null,
    },
    events: [
      {
        delayMs: 0,
        delta: {
          key: "hypotenuse",
          kind: "text",
          delta: [
            "设两条直角边长度为 $a$ 和 \\(b\\)，由勾股定理可得",
            "",
            "\\[c = \\sqrt{a^2 + b^2}\\]",
            "",
            "```ts",
            "function hypotenuse(a: number, b: number): number {",
          ].join("\n"),
        },
      },
      {
        delayMs: 1600,
        delta: {
          key: "hypotenuse",
          kind: "text",
          delta: "\n  return Math.hypot(a, b);\n}\n```",
        },
      },
      {
        delayMs: 1200,
        delta: {
          key: "hypotenuse",
          kind: "text",
          delta: "\n\n例如，`hypotenuse(3, 4)` 返回 5。",
        },
        done: true,
      },
    ],
  },
];

export function findChatReplayPreset(id: string): ChatReplayPreset {
  return CHAT_REPLAY_PRESETS.find(p => p.id === id) ?? CHAT_REPLAY_PRESETS[0]!;
}
