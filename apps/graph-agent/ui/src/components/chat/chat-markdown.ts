import type { ConfigureMarkdownIt } from "@lovekicher/omnichat";
import type { ResolvedColorScheme } from "@astra-conductor/shared-ui";
import type { HighlighterGeneric } from "shiki/core";

// 只打包聊天常用语法，使用本地 WASM，无需访问 CDN。
const shikiLangs = {
  bash: () => import("shiki/langs/bash.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  log: () => import("shiki/langs/log.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
} as const;

// 覆盖 shared-ui 全部主题预设的 shikiThemeId，按需懒加载对应配色分片。
const shikiThemes = {
  "ayu-light": () => import("shiki/themes/ayu-light.mjs"),
  "catppuccin-latte": () => import("shiki/themes/catppuccin-latte.mjs"),
  "catppuccin-mocha": () => import("shiki/themes/catppuccin-mocha.mjs"),
  "dark-plus": () => import("shiki/themes/dark-plus.mjs"),
  "everforest-dark": () => import("shiki/themes/everforest-dark.mjs"),
  "github-dark": () => import("shiki/themes/github-dark.mjs"),
  "github-light": () => import("shiki/themes/github-light.mjs"),
  "light-plus": () => import("shiki/themes/light-plus.mjs"),
  "one-dark-pro": () => import("shiki/themes/one-dark-pro.mjs"),
  "one-light": () => import("shiki/themes/one-light.mjs"),
  "rose-pine": () => import("shiki/themes/rose-pine.mjs"),
  "rose-pine-dawn": () => import("shiki/themes/rose-pine-dawn.mjs"),
  "solarized-dark": () => import("shiki/themes/solarized-dark.mjs"),
  "solarized-light": () => import("shiki/themes/solarized-light.mjs"),
  "vitesse-light": () => import("shiki/themes/vitesse-light.mjs"),
} as const;

type ChatShikiLangId = keyof typeof shikiLangs;
export type ChatShikiThemeId = keyof typeof shikiThemes;

interface ChatMarkdownRuntime {
  katex: typeof import("@mdit/plugin-katex").katex;
  fromHighlighter: typeof import("@shikijs/markdown-it/core").fromHighlighter;
  highlighter: HighlighterGeneric<ChatShikiLangId, ChatShikiThemeId>;
}

const katexOptions = {
  delimiters: "all" as const,
  mathFence: true,
  trust: false,
  throwOnError: false,
  maxSize: 20,
  logger: () => false as const,
};

let runtimePromise: Promise<ChatMarkdownRuntime> | null = null;
let resolvedRuntime: ChatMarkdownRuntime | null = null;
const loadedThemes = new Set<ChatShikiThemeId>();
const pendingThemes = new Map<ChatShikiThemeId, Promise<void>>();
const configuratorCache = new Map<ChatShikiThemeId, ConfigureMarkdownIt>();

export function isSupportedChatShikiThemeId(
  themeId: string,
): themeId is ChatShikiThemeId {
  return Object.hasOwn(shikiThemes, themeId);
}

export function resolveChatShikiThemeId(
  shikiThemeId: string,
  scheme: ResolvedColorScheme = "light",
): ChatShikiThemeId {
  if (isSupportedChatShikiThemeId(shikiThemeId)) return shikiThemeId;
  return scheme === "dark" ? "dark-plus" : "light-plus";
}

export function hasStartedChatMarkdownRuntime(): boolean {
  return runtimePromise !== null;
}

export function isChatMarkdownThemeReady(themeId: ChatShikiThemeId): boolean {
  return resolvedRuntime !== null && loadedThemes.has(themeId);
}

function loadChatMarkdownRuntime(
  initialTheme: ChatShikiThemeId,
): Promise<ChatMarkdownRuntime> {
  if (runtimePromise) return runtimePromise;
  runtimePromise = (async () => {
    const [
      { katex },
      { fromHighlighter },
      { createBundledHighlighter },
      { createOnigurumaEngine },
      { default: initOniguruma },
    ] = await Promise.all([
      import("@mdit/plugin-katex"),
      import("@shikijs/markdown-it/core"),
      import("shiki/core"),
      import("shiki/engine/oniguruma"),
      import("shiki/onig.wasm?init"),
      import("katex/dist/katex.min.css"),
    ]);

    const createHighlighter = createBundledHighlighter({
      engine: () => createOnigurumaEngine(initOniguruma),
      langs: shikiLangs,
      themes: shikiThemes,
    });
    const highlighter = await createHighlighter({
      langs: Object.keys(shikiLangs) as ChatShikiLangId[],
      themes: [initialTheme],
    });
    loadedThemes.add(initialTheme);
    resolvedRuntime = { katex, fromHighlighter, highlighter };
    return resolvedRuntime;
  })().catch((error: unknown) => {
    runtimePromise = null;
    throw error;
  });
  return runtimePromise;
}

async function ensureChatMarkdownRuntime(
  themeId: ChatShikiThemeId,
): Promise<ChatMarkdownRuntime> {
  const runtime = await loadChatMarkdownRuntime(themeId);
  if (!loadedThemes.has(themeId)) {
    let pending = pendingThemes.get(themeId);
    if (!pending) {
      pending = runtime.highlighter
        .loadTheme(themeId)
        .then(() => {
          loadedThemes.add(themeId);
        })
        .finally(() => {
          pendingThemes.delete(themeId);
        });
      pendingThemes.set(themeId, pending);
    }
    await pending;
  }
  return runtime;
}

export async function ensureChatMarkdownTheme(themeId: ChatShikiThemeId): Promise<void> {
  await ensureChatMarkdownRuntime(themeId);
}

function applyChatMarkdown(
  md: Parameters<ConfigureMarkdownIt>[0],
  runtime: ChatMarkdownRuntime,
  themeId: ChatShikiThemeId,
): void {
  md.use(
    runtime.fromHighlighter(runtime.highlighter, {
      theme: themeId,
      fallbackLanguage: "log",
    }),
  );
  md.use(runtime.katex, katexOptions);
}

// 按 Shiki 主题 ID 缓存稳定回调引用，避免流式输出或重入对话页重复初始化；
// 主题与运行时均已就绪时同步配置，使应用主题切换无未着色闪烁。
export function getChatMarkdownConfigurator(
  themeId: ChatShikiThemeId,
): ConfigureMarkdownIt {
  const cached = configuratorCache.get(themeId);
  if (cached) return cached;
  const configure: ConfigureMarkdownIt = md => {
    if (resolvedRuntime && loadedThemes.has(themeId)) {
      applyChatMarkdown(md, resolvedRuntime, themeId);
      return;
    }
    return ensureChatMarkdownRuntime(themeId).then(runtime => {
      applyChatMarkdown(md, runtime, themeId);
    });
  };
  configuratorCache.set(themeId, configure);
  return configure;
}
