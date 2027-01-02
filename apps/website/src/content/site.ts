import type { SiteConfig } from "./types";

const REPO_URL = "https://github.com/SwingCosmic/astra-conductor";
const RELEASES_URL = `${REPO_URL}/releases`;
const ISSUES_URL = `${REPO_URL}/issues`;

export const siteConfig: SiteConfig = {
  brandName: "AstraConductor",
  brandTagline: "面向本地与多设备 AI 工作流的开源产品族",
  repoUrl: REPO_URL,
  releasesUrl: RELEASES_URL,
  issuesUrl: ISSUES_URL,
  products: [
    {
      id: "polyquota",
      name: "PolyQuota",
      badge: "0.9.0",
      tagline: "多订阅配额监控与历史分析",
      hash: "#/polyquota",
      iconKey: "polyquota",
    },
    {
      id: "graph-agent",
      name: "GraphAgent",
      badge: "占位",
      tagline: "多智能体协作与模型工作台",
      hash: "#/graph-agent",
      iconKey: "graph-agent",
    },
  ],
  polyquotaNav: [
    { id: "overview", label: "产品定位" },
    { id: "features", label: "核心功能" },
    { id: "architecture", label: "架构流程" },
    { id: "providers", label: "支持列表" },
    { id: "boundaries", label: "安全与边界" },
    { id: "roadmap", label: "路线与共建" },
  ],
  graphAgentNav: [],
  headerLinks: [
    {
      label: "Releases",
      href: RELEASES_URL,
      variant: "ghost",
      external: true,
    },
    {
      label: "GitHub",
      href: REPO_URL,
      variant: "secondary",
      external: true,
    },
  ],
  themeToggle: {
    lightLabel: "浅色",
    darkLabel: "深色",
    ariaLabel: "切换页面浅色与深色主题",
  },
  footer: {
    summary:
      "AstraConductor 包含 PolyQuota 与 GraphAgent 两款独立交付的开源产品，共享底层多供应商与安全凭据底座。",
    licenseNote: "开源代码托管于 GitHub，协议实现均保留上游源码依据与追溯记录。",
    groups: [
      {
        title: "产品",
        links: [
          {
            label: "PolyQuota 0.9.0",
            href: "#/polyquota",
            targetProduct: "polyquota",
          },
          {
            label: "GraphAgent",
            href: "#/graph-agent",
            targetProduct: "graph-agent",
          },
          {
            label: "Windows 安装包",
            href: RELEASES_URL,
            external: true,
          },
        ],
      },
      {
        title: "工程文档",
        links: [
          {
            label: "项目架构与包边界",
            href: `${REPO_URL}/blob/main/docs/architecture.md`,
            external: true,
          },
          {
            label: "供应商接入清单",
            href: `${REPO_URL}/blob/main/docs/common/core/provider/provider-catalog.md`,
            external: true,
          },
          {
            label: "协议源码依据与复用规则",
            href: `${REPO_URL}/blob/main/docs/common/core/protocol-source-policy.md`,
            external: true,
          },
          {
            label: "凭据共享设计",
            href: `${REPO_URL}/blob/main/docs/common/core/credential-sharing/design.md`,
            external: true,
          },
        ],
      },
      {
        title: "社区与反馈",
        links: [
          {
            label: "GitHub 仓库",
            href: REPO_URL,
            external: true,
          },
          {
            label: "提交档位样本与建议",
            href: ISSUES_URL,
            external: true,
          },
          {
            label: "反馈与脱敏指南",
            href: `${REPO_URL}/blob/main/docs/polyquota/feedback.md`,
            external: true,
          },
          {
            label: "Astra Credential Broker",
            href: "https://github.com/SwingCosmic/astra-credential-broker/releases",
            external: true,
          },
        ],
      },
    ],
  },
};
