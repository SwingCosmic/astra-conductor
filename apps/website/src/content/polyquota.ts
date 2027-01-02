import type { PolyQuotaPageContent } from "./types";

const REPO_URL = "https://github.com/SwingCosmic/astra-conductor";

export const polyquotaContent: PolyQuotaPageContent = {
  hero: {
    badge: "Windows 桌面托盘工具",
    version: "0.9.0",
    title: "PolyQuota",
    headline: "统一查看多账号 AI 订阅余量与重置时间，不代理推理流量",
    summary: [
      "常驻 Windows 系统托盘的本地订阅配额监控工具，在一屏内聚合 9 家供应商 11 个订阅入口的剩余额度、重置倒计时与额外权益。",
      "直接查询上游配额接口而不介入模型推理链路，支持窗口级低额预警、重置卡确认使用与千问个人版历史用量拆解。",
    ],
    actions: [
      {
        label: "下载 GitHub Releases",
        href: `${REPO_URL}/releases`,
        variant: "primary",
        external: true,
      },
      {
        label: "查看源代码",
        href: REPO_URL,
        variant: "secondary",
        external: true,
      },
    ],
    metrics: [
      { value: "9 家供应商", label: "主流 AI 订阅覆盖" },
      { value: "11 个订阅入口", label: "同供应商多账号并管" },
      { value: "零推理代理", label: "推理与查量彻底分离" },
      { value: "本机逐号加密", label: "私有 SQLite 安全落盘" },
    ],
  },

  values: {
    id: "overview",
    kicker: "产品定位",
    title: "为 Windows 多订阅开发者设计的独立查量工具",
    summary: "将配额监控与模型路由解耦，低侵入呈现跨平台、跨周期的可行动余量信息。",
    items: [
      {
        id: "fragmented-windows",
        index: "01",
        title: "统一分散的周期与重置时间",
        problem:
          "各家订阅分别采用 5 小时、周、月与模型分组等不同口径，逐页核对耗时且易误判。",
        solution:
          "一屏聚合全部账号余量与重置倒计时，页头双环同步汇总短周期与周周期综合剩余。",
      },
      {
        id: "zero-proxy",
        index: "02",
        title: "查量不绕经推理反代",
        problem:
          "仅为了监控剩余额度而搭建网关、改写编辑器地址，会额外引入配置复杂度与链路故障面。",
        solution:
          "直接请求上游配额接口，不转发推理流量，可与官方客户端或现有反代网关并行使用。",
      },
      {
        id: "windows-tray",
        index: "03",
        title: "Windows 原生托盘与预警",
        problem:
          "现有菜单栏工具偏重 macOS，Windows 开发者在编码时缺少常驻状态指示与窗口告警。",
        solution: "提供四态托盘换色、任务栏进度条与单窗口 ≤20% / ≤5% 分级系统通知。",
      },
      {
        id: "on-demand-history",
        index: "04",
        title: "按需直查供应商历史明细",
        problem:
          "本地日志采集工具需逐台提前部署上报进程，无法查看安装前的历史峰值与订阅权益。",
        solution:
          "首批支持千问 Token Plan 个人版直查供应商侧记录，安装授权即可回看近 30 天构成。",
      },
    ],
  },

  features: {
    id: "features",
    kicker: "核心功能 · 0.9.0",
    title: "覆盖日常监控与复盘的 6 项核心能力",
    summary: "切换标签查看每项能力的界面结构与关键指标。",
    items: [
      {
        id: "unified-overview",
        previewKind: "codex-pair",
        tabLabel: "多订阅总览",
        title: "同供应商多账号并行对照",
        summary:
          "同一供应商可接入多个账号独立命名与启停，直观对比不同档位的窗口周期与重置日期。",
        points: [
          "页头双环加权估算 5 小时与本周综合剩余，实时联动托盘图标",
          "个人号与工作号同屏对照余量、重置日期与附加额度",
          "内置 12 套浅深主题，动态跟随环境变量与 Windows 系统代理",
        ],
      },
      {
        id: "priority-alerts",
        previewKind: "priority-alerts",
        tabLabel: "低额预警排序",
        title: "剩余升序置顶与两级系统通知",
        summary:
          "按剩余比例从低到高自动排序，将最先触底的订阅置顶并按窗口阈值触发桌面提醒。",
        points: [
          "绿、橙、红三档色阶直观区分充裕、偏低与告警窗口",
          "单窗口降至 ≤20% 触发普通提醒，≤5% 升级高危通知",
          "默认每 15 分钟自动刷新，间隔支持 5 至 1440 分钟自定义",
        ],
      },
      {
        id: "entitlements",
        previewKind: "reset-cards",
        tabLabel: "重置卡与加油包",
        title: "重置卡确认使用与附加权益独立呈现",
        summary:
          "将主配额窗口与重置机会、加油包及额外余额分栏管理，关键消耗操作支持逐次确认。",
        points: [
          "支持 Codex、智谱 GLM / Z.ai 与 Grok Build 重置卡按有效期查询与使用",
          "展示千问个人版加油包汇总与逐包余量，登录到期前 4 小时提醒",
          "只读呈现 Codex Credits、Grok 额外余额与 Antigravity AI 点数",
        ],
      },
      {
        id: "history-analytics",
        previewKind: "token-breakdown",
        tabLabel: "历史用量拆解",
        badge: "千问个人版首批",
        title: "按需查询 Token 构成与缓存命中率",
        summary:
          "直查供应商侧近 30 天与近 7 天统计，拆分未缓存输入、缓存输入与输出比例。",
        points: [
          "覆盖日、小时、分钟多粒度下钻，按天视图支持单模型筛选",
          "按输入量加权计算缓存命中率，清晰区分缓存占比与命中率",
          "支持柱状图、折线图、日期热力图与饼图切换及分页明细表",
        ],
      },
      {
        id: "tool-usage",
        previewKind: "tool-calls",
        tabLabel: "工具调用统计",
        badge: "千问个人版首批",
        title: "服务端工具调用次数多维统计",
        summary:
          "独立统计网页搜索、网页抓取与代码解释器等工具调用次数及占比，与 Token 维度分表展示。",
        points: [
          "按日展示网页搜索、网页抓取、代码解释器、搜图等工具调用分布",
          "复用四类交互图表与分页表格，快速定位高频工具消耗峰值",
          "独立于模型 Token 计数，避免不同计量单位混算",
        ],
      },
      {
        id: "tier-transparency",
        previewKind: "tier-inspector",
        tabLabel: "档位解析自查",
        title: "套餐原始标识与倍率透明核对",
        summary:
          "点击任意卡片的套餐标签即可查看上游原始标识、本地匹配结果与综合估算倍率。",
        points: [
          "清晰列出原始标识、匹配档位与用于双环汇总的估算倍率",
          "遇到新档位或未返回标识时明确标注未识别，仍照常展示配额窗口",
          "便于用户仅提取非敏感套餐字段反馈上游档位变化",
        ],
      },
    ],
  },

  diagrams: {
    id: "architecture",
    kicker: "架构与流程",
    title: "零推理代理双路径与轮询预警闭环",
    summary: "点击步骤或播放动画，查看 PolyQuota 的请求隔离路径与定时预警流转。",
    dualPath: {
      id: "dual-path",
      kicker: "图 A · 请求与存储隔离",
      title: "零推理代理双路径架构",
      summary: "推理流量与配额查询完全分离，账号凭据默认在本地逐号加密落盘。",
      controls: {
        playLabel: "播放流程",
        pauseLabel: "暂停演示",
        resetLabel: "重置步骤",
      },
      steps: [
        {
          id: "inference-direct",
          stepNumber: "01",
          label: "推理直连",
          title: "推理链路保持原样",
          description:
            "编辑器、CLI 或现有网关继续直连模型上游，提示词与响应不经过 PolyQuota。",
          highlightNodes: ["editor", "inference-upstream"],
          highlightEdges: ["edge-inference"],
          badge: "零提示词经过",
        },
        {
          id: "quota-lookup",
          stepNumber: "02",
          label: "独立查量",
          title: "直接查询上游配额接口",
          description:
            "本地 Hono 与 Core 适配器仅请求认证、订阅配额与监控接口，不发起对话请求。",
          highlightNodes: ["polyquota", "quota-upstream"],
          highlightEdges: ["edge-quota"],
          badge: "只读监控协议",
        },
        {
          id: "local-vault",
          stepNumber: "03",
          label: "本地加密",
          title: "私有 SQLite 逐账号加密",
          description:
            "凭据经 Electron safeStorage 逐号加密落盘，仅驻留于本产品独占数据库。",
          highlightNodes: ["polyquota", "local-vault"],
          highlightEdges: ["edge-vault"],
          badge: "拒绝明文降级",
        },
        {
          id: "optional-broker",
          stepNumber: "04",
          label: "可选共享",
          title: "经独立 Broker 与 GraphAgent 共享",
          description:
            "按需接入受限命名管道与双向 HMAC 鉴权的独立 Broker，两产品业务库物理隔离。",
          highlightNodes: ["polyquota", "broker"],
          highlightEdges: ["edge-broker"],
          badge: "无 HTTP 端口",
        },
      ],
    },
    alertFlow: {
      id: "alert-flow",
      kicker: "图 B · 监控与响应闭环",
      title: "定时轮询、分级预警与确认重置",
      summary: "覆盖后台调度、窗口阈值检测、同周期防打扰去重到重置卡人工确认。",
      controls: {
        playLabel: "播放流程",
        pauseLabel: "暂停演示",
        resetLabel: "重置步骤",
      },
      steps: [
        {
          id: "scheduled-poll",
          stepNumber: "01",
          label: "定时轮询",
          title: "批量刷新与动态代理跟随",
          description:
            "仅轮询已启用账号，每次请求前动态解析环境变量与 Windows 系统代理。",
          highlightNodes: ["scheduler", "adapter"],
          highlightEdges: ["edge-poll"],
          badge: "5–1440 分钟可调",
        },
        {
          id: "threshold-eval",
          stepNumber: "02",
          label: "阈值判定",
          title: "逐个窗口分级评估",
          description:
            "归一化各供应商配额窗口后分别校验剩余比例，≤20% 预警、≤5% 升级高危。",
          highlightNodes: ["adapter", "evaluator"],
          highlightEdges: ["edge-eval"],
          badge: "≤20% / ≤5% 两级",
        },
        {
          id: "dedup-notify",
          stepNumber: "03",
          label: "去重联动",
          title: "同周期去重并更新托盘",
          description:
            "同窗口同级别在同一重置周期内仅通知一次，页头双环、托盘与任务栏同步更新。",
          highlightNodes: ["evaluator", "dedup", "desktop-alert"],
          highlightEdges: ["edge-dedup", "edge-notify"],
          badge: "同周期防打扰",
        },
        {
          id: "reset-confirm",
          stepNumber: "04",
          label: "确认操作",
          title: "逐次确认使用重置卡",
          description:
            "收到提醒后查看额外权益或可用重置次数，确认后再向上游提交单次重置。",
          highlightNodes: ["desktop-alert", "reset-confirm"],
          highlightEdges: ["edge-reset"],
          badge: "人工逐次确认",
        },
      ],
    },
  },

  providers: {
    id: "providers",
    kicker: "供应商支持 · 0.9.0",
    title: "9 家供应商，11 个订阅入口",
    summary: "全部入口均支持同供应商多账号独立管理。点击上方能力标签可高亮对应入口。",
    countBadge: "9 家供应商 · 11 个入口",
    filterAllLabel: "全部",
    capabilityFilters: [
      "重置卡",
      "加油包",
      "历史明细",
      "CLI 导入",
      "OAuth",
      "设备码",
      "API Key",
    ],
    entries: [
      {
        id: "openai-codex",
        code: "OA",
        name: "OpenAI Codex",
        capabilities: ["多周期", "重置卡", "OAuth", "CLI 导入"],
      },
      {
        id: "bigmodel-coding-plan",
        code: "BM",
        name: "BigModel Coding Plan",
        capabilities: ["多周期", "重置卡", "CLI 导入", "API Key"],
      },
      {
        id: "zai-coding-plan",
        code: "ZA",
        name: "Z.ai Coding Plan",
        capabilities: ["多周期", "重置卡", "CLI 导入", "API Key"],
      },
      {
        id: "grok-build",
        code: "GK",
        name: "Grok Build",
        capabilities: ["多周期", "重置卡", "OAuth", "CLI 导入"],
      },
      {
        id: "antigravity",
        code: "AG",
        name: "Antigravity",
        capabilities: ["多周期", "OAuth"],
      },
      {
        id: "claude-code",
        code: "CC",
        name: "Claude Code",
        capabilities: ["多周期", "CLI 导入"],
      },
      {
        id: "opencode-go",
        code: "OC",
        name: "OpenCode Go",
        capabilities: ["多周期", "API Key"],
      },
      {
        id: "github-copilot",
        code: "GH",
        name: "GitHub Copilot",
        capabilities: ["多周期", "设备码"],
      },
      {
        id: "kimi-code-cn",
        code: "KM",
        name: "Kimi Code 国内版",
        capabilities: ["多周期", "加油包", "设备码", "API Key"],
      },
      {
        id: "kimi-code-global",
        code: "KM",
        name: "Kimi Code 国际版",
        capabilities: ["多周期", "加油包", "设备码", "API Key"],
      },
      {
        id: "aliyun-token-plan-personal",
        code: "QW",
        name: "百炼 · 千问 Token Plan 个人版",
        capabilities: ["历史明细", "加油包", "设备码"],
      },
    ],
  },

  boundaries: {
    id: "boundaries",
    kicker: "安全与使用边界",
    title: "关键安全机制与免责说明",
    summary: "以下为 PolyQuota 0.9.0 在凭据保护、上游合规与数据口径方面的集中边界说明。",
    items: [
      {
        id: "credential-isolation",
        title: "本机加密与可选 Broker 隔离",
        detail:
          "默认通过 Electron safeStorage 逐号加密写入产品独占 SQLite，不可用时拒绝明文保存；CLI 导入只读不回写，窗口启用沙箱隔离且不上传遥测。与 GraphAgent 共享凭据需按需启用独立 Astra Credential Broker，两产品业务库始终物理隔离；系统安全存储不防备同用户权限下的本地恶意程序。",
      },
      {
        id: "upstream-compliance",
        title: "零推理代理与上游服务条款",
        detail:
          "PolyQuota 不转发推理流量、不抓 Cookie、不试发测试对话，也不对封禁率或免风控做任何承诺。账号授权、令牌刷新、定时轮询与确认重置均按上游接口访问，使用需遵守各供应商服务条款。",
      },
      {
        id: "feature-scope",
        title: "操作确认与统计口径",
        detail:
          "重置卡仅在人工逐次确认后提交，不自动消耗权益或购买额度；历史用量明细按需直查供应商侧记录，0.9.0 首批仅支持百炼 / 千问 Token Plan 个人版，不归因到具体本地设备、仓库或单条提示词，且不可直接等价为套餐扣费。",
      },
      {
        id: "demo-and-roadmap",
        title: "演示数据与路线图说明",
        detail:
          "本页面中的界面示意均基于脱敏模拟数据，不代表真实账号余量或官方定价；下方路线图条目来自仓库设计文档，代表演进方向而非交付承诺。",
      },
    ],
  },

  roadmap: {
    id: "roadmap",
    kicker: "路线图与社区共建",
    title: "后续方向与参与方式",
    summary:
      "围绕通用历史明细、团队版支持与档位校准持续演进，欢迎提交脱敏样本或代码 PR。",
    tracks: [
      {
        id: "analytics-expansion",
        statusLabel: "规划中",
        title: "更多供应商额度与通用历史明细",
        summary:
          "基于通用 UsageAnalyticsView 多图表契约，按可核验协议依据扩展更多供应商与明细页。",
      },
      {
        id: "qwen-team",
        statusLabel: "待实施",
        title: "千问 Token Plan 团队版用量",
        summary: "补齐管理员识别、个人席位余量与团队共享额度包汇总。",
      },
      {
        id: "cross-platform",
        statusLabel: "探索中",
        title: "跨平台适配与自定义阈值",
        summary:
          "探索 macOS / Linux 托盘与代理支持、按窗口自定义告警阈值及开机自启策略。",
      },
      {
        id: "tier-calibration",
        statusLabel: "持续维护",
        title: "订阅档位目录持续校准",
        summary: "依据社区脱敏样本持续修正上游套餐改名、新档位上线与权重漂移。",
      },
    ],
    communityTitle: "参与档位校准与协议共建",
    communitySummary: "普通用户可提交非敏感套餐字段，开发者可按协议来源规范直接提 PR。",
    safetyRule: {
      title: "公开反馈安全红线：仅提交手抄的非敏感文字",
      detail:
        "严禁在公开 Issue 中附带账号、邮箱、组织标识、API Key、令牌、Cookie、设备码、授权链接、凭据文件、原始响应、日志或含隐私信息的截图。",
    },
    communityColumns: [
      {
        id: "tier-feedback",
        title: "提交脱敏档位样本与建议",
        summary:
          "卡片档位未识别、误标旧版，或需要新增订阅支持时，可先检索 Issues 再按模板反馈。",
        items: [
          "优先核对：Grok 新 Super / Ultra、Antigravity AI Plus / Team、Kimi 新旧档、Claude Code 与 Copilot 付费档",
          "点击卡片套餐标签查看原始标识，仅手抄套餐全名、原始标识与可见窗口类型",
        ],
        links: [
          {
            label: "前往 GitHub Issues",
            href: `${REPO_URL}/issues`,
            variant: "primary",
            external: true,
          },
          {
            label: "反馈模板与脱敏规则",
            href: `${REPO_URL}/blob/main/docs/polyquota/feedback.md`,
            variant: "secondary",
            external: true,
          },
        ],
      },
      {
        id: "developer-pr",
        title: "开发者协议共建与 PR",
        summary:
          "欢迎贡献新供应商适配器、历史明细对接与跨平台能力，动手前请确认合规与包边界。",
        items: [
          "所有协议实现均须具备可复核的公开源码依据，不将 references 目录引入运行时",
          "遵守 packages/core 与 packages/contract 边界，提交前通过全量检查与测试",
        ],
        links: [
          {
            label: "协议源码依据规则",
            href: `${REPO_URL}/blob/main/docs/common/core/protocol-source-policy.md`,
            variant: "secondary",
            external: true,
          },
          {
            label: "供应商接入清单",
            href: `${REPO_URL}/blob/main/docs/common/core/provider/provider-catalog.md`,
            variant: "ghost",
            external: true,
          },
          {
            label: "项目架构文档",
            href: `${REPO_URL}/blob/main/docs/architecture.md`,
            variant: "ghost",
            external: true,
          },
        ],
      },
    ],
  },
};
