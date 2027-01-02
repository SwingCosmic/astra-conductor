export type ProductId = "polyquota" | "graph-agent";

export type FeaturePreviewKind =
  | "codex-pair"
  | "priority-alerts"
  | "reset-cards"
  | "token-breakdown"
  | "tool-calls"
  | "tier-inspector";

export type ProviderCapabilityTag =
  | "多周期"
  | "重置卡"
  | "加油包"
  | "历史明细"
  | "CLI 导入"
  | "OAuth"
  | "设备码"
  | "API Key";

export type DiagramId = "dual-path" | "alert-flow";

export interface ActionLink {
  label: string;
  href: string;
  variant?: "primary" | "secondary" | "ghost";
  external?: boolean;
  targetProduct?: ProductId;
}

export interface NavAnchor {
  id: string;
  label: string;
}

export interface ProductSwitcherItem {
  id: ProductId;
  name: string;
  badge: string;
  tagline: string;
  hash: string;
  iconKey: ProductId;
}

export interface FooterLinkGroup {
  title: string;
  links: ActionLink[];
}

export interface SiteConfig {
  brandName: string;
  brandTagline: string;
  repoUrl: string;
  releasesUrl: string;
  issuesUrl: string;
  products: ProductSwitcherItem[];
  polyquotaNav: NavAnchor[];
  graphAgentNav: NavAnchor[];
  headerLinks: ActionLink[];
  themeToggle: {
    lightLabel: string;
    darkLabel: string;
    ariaLabel: string;
  };
  footer: {
    summary: string;
    licenseNote: string;
    groups: FooterLinkGroup[];
  };
}

export interface HeroMetric {
  value: string;
  label: string;
}

export interface ValueCard {
  id: string;
  index: string;
  title: string;
  problem: string;
  solution: string;
}

export interface FeatureShowcaseItem {
  id: string;
  previewKind: FeaturePreviewKind;
  tabLabel: string;
  badge?: string;
  title: string;
  summary: string;
  points: string[];
}

export interface DiagramStep {
  id: string;
  stepNumber: string;
  label: string;
  title: string;
  description: string;
  highlightNodes: string[];
  highlightEdges: string[];
  badge?: string;
}

export interface ArchitectureDiagramContent {
  id: DiagramId;
  kicker: string;
  title: string;
  summary: string;
  controls: {
    playLabel: string;
    pauseLabel: string;
    resetLabel: string;
  };
  steps: DiagramStep[];
}

export interface ProviderEntry {
  id: string;
  code: string;
  name: string;
  capabilities: ProviderCapabilityTag[];
}

export interface BoundaryItem {
  id: string;
  title: string;
  detail: string;
}

export interface RoadmapTrack {
  id: string;
  statusLabel: string;
  title: string;
  summary: string;
}

export interface CommunityColumn {
  id: string;
  title: string;
  summary: string;
  items: string[];
  links: ActionLink[];
}

export interface PolyQuotaPageContent {
  hero: {
    badge: string;
    version: string;
    title: string;
    headline: string;
    summary: string[];
    actions: ActionLink[];
    metrics: HeroMetric[];
  };
  values: {
    id: string;
    kicker: string;
    title: string;
    summary: string;
    items: ValueCard[];
  };
  features: {
    id: string;
    kicker: string;
    title: string;
    summary: string;
    items: FeatureShowcaseItem[];
  };
  diagrams: {
    id: string;
    kicker: string;
    title: string;
    summary: string;
    dualPath: ArchitectureDiagramContent;
    alertFlow: ArchitectureDiagramContent;
  };
  providers: {
    id: string;
    kicker: string;
    title: string;
    summary: string;
    countBadge: string;
    filterAllLabel: string;
    capabilityFilters: ProviderCapabilityTag[];
    entries: ProviderEntry[];
  };
  boundaries: {
    id: string;
    kicker: string;
    title: string;
    summary: string;
    items: BoundaryItem[];
  };
  roadmap: {
    id: string;
    kicker: string;
    title: string;
    summary: string;
    tracks: RoadmapTrack[];
    communityTitle: string;
    communitySummary: string;
    safetyRule: {
      title: string;
      detail: string;
    };
    communityColumns: CommunityColumn[];
  };
}

export interface GraphAgentHighlight {
  label: string;
  title: string;
  detail: string;
}

export interface GraphAgentPageContent {
  statusBadge: string;
  versionBadge: string;
  title: string;
  headline: string;
  summary: string[];
  highlights: GraphAgentHighlight[];
  actions: ActionLink[];
}
