import type { GraphAgentPageContent } from "./types";

const REPO_URL = "https://github.com/SwingCosmic/astra-conductor";

export const graphAgentContent: GraphAgentPageContent = {
  statusBadge: "独立产品页待填充 · 持续开发中",
  versionBadge: "源码 0.3.5",
  title: "GraphAgent",
  headline: "多智能体协作平台与原生模型工作台",
  summary: [
    "GraphAgent 是 AstraConductor 产品族中的另一款独立产品，提供 Web 与 Electron 同源双端，聚焦多协议模型管理与自由执行图多智能体协作。",
    "当前已实现多层加密凭据隔离、多账号原生模型目录与流式直连试聊；多智能体协作引擎仍在持续开发中，本产品主页暂留占位。",
  ],
  highlights: [
    {
      label: "交付形态",
      title: "Web 与 Electron 同源双端",
      detail: "同一套前端与 Hono 业务服务同时支撑桌面端与独立 Web 宿主。",
    },
    {
      label: "已实现基础",
      title: "多协议模型目录与直连试聊",
      detail: "覆盖 OpenAI、Anthropic、Gemini 原生协议、参数继承覆盖与 New API 适配。",
    },
    {
      label: "凭据隔离",
      title: "独立 Broker 共享与业务库隔离",
      detail:
        "可与 PolyQuota 经独立 Credential Broker 共享凭据，两款产品业务库物理隔离。",
    },
  ],
  actions: [
    {
      label: "返回 PolyQuota 0.9.0 主页",
      href: "#/polyquota",
      variant: "primary",
      targetProduct: "polyquota",
    },
    {
      label: "阅读设计文档",
      href: `${REPO_URL}/blob/main/docs/graph-agent/README.md`,
      variant: "secondary",
      external: true,
    },
    {
      label: "查看仓库源码",
      href: REPO_URL,
      variant: "ghost",
      external: true,
    },
  ],
};
