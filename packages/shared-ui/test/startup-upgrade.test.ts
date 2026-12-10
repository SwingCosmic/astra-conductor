import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  IStartupUpgradeService,
  PublicOfferingDescriptor,
  PublicProviderDescriptor,
  ServiceResult,
  StartupUpgradeStatus,
} from "@astra-conductor/contract/common";
import {
  ProviderMark,
  StartupGate,
  StartupUpgradeOverlay,
  resolveCustomProviderIcon,
  resolveOfferingIcon,
  resolveProviderIcon,
  startupUpgradeServiceKey,
} from "../src/index";

function makeStatus(overrides: Partial<StartupUpgradeStatus> = {}): StartupUpgradeStatus {
  return {
    phase: "upgrading",
    targetBusinessVersion: 2,
    targetCredentialVersion: 2,
    total: 24,
    completed: 0,
    percent: 0,
    currentLabel: "正在升级供应商数据…",
    ...overrides,
  };
}

function mockReducedMotion(matches: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" ? matches : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("provider and offering icon resolution", () => {
  const googleProvider: PublicProviderDescriptor = {
    provider: "google",
    displayName: "Google",
    iconKey: "google",
    offerings: [
      {
        id: "antigravity",
        provider: "google",
        displayName: "Antigravity",
        iconKey: "antigravity",
        authMethods: [],
        plans: [],
      },
      {
        id: "gemini-api-key",
        provider: "google",
        displayName: "Gemini API",
        iconKey: "gemini",
        authMethods: [],
        plans: [],
      },
    ],
  };

  it("resolves all built-in provider and offering iconKeys to distinct assets", () => {
    const providerKeys = [
      "openai",
      "anthropic",
      "google",
      "zai",
      "xai",
      "moonshot",
      "deepseek",
      "github",
      "opencode",
      "api-key",
    ];
    for (const key of providerKeys) {
      expect(resolveProviderIcon({ iconKey: key }), `provider iconKey=${key}`).toBeTruthy();
    }

    expect(resolveProviderIcon(googleProvider)).toMatch(/google\.svg$/);
    expect(resolveOfferingIcon(googleProvider.offerings[0], googleProvider)).toMatch(
      /antigravity\.png$/,
    );
    expect(resolveOfferingIcon(googleProvider.offerings[1], googleProvider)).toMatch(
      /gemini\.svg$/,
    );
    expect(resolveOfferingIcon({ iconKey: "bigmodel" }, { iconKey: "zai" })).toMatch(
      /bigmodel\.svg$/,
    );
    expect(resolveOfferingIcon({ iconKey: "zai" }, { iconKey: "zai" })).toMatch(/zai\.svg$/);
    expect(resolveOfferingIcon({ iconKey: "codex" }, { iconKey: "openai" })).toMatch(
      /openai\.svg$/,
    );
    expect(resolveOfferingIcon({ iconKey: "openai" }, { iconKey: "openai" })).toMatch(
      /openai\.svg$/,
    );
    expect(resolveOfferingIcon({ iconKey: "claude" }, { iconKey: "anthropic" })).toMatch(
      /claude\.svg$/,
    );
    expect(resolveOfferingIcon({ iconKey: "grok" }, { iconKey: "xai" })).toMatch(/grok\.svg$/);
    expect(resolveOfferingIcon({ iconKey: "kimi" }, { iconKey: "moonshot" })).toMatch(/kimi\.svg$/);
    expect(resolveOfferingIcon({ iconKey: "copilot" }, { iconKey: "github" })).toMatch(
      /copilot\.svg$/,
    );
    expect(resolveOfferingIcon({ iconKey: "opencode" }, { iconKey: "opencode" })).toMatch(
      /opencode\.svg$/,
    );
  });

  it("never borrows child offering icons for providers and degrades unknown iconKeys cleanly", () => {
    const missingProvider: PublicProviderDescriptor = {
      provider: "mystery-vendor",
      displayName: "Mystery Vendor",
      iconKey: "nonexistent-brand",
      offerings: [
        {
          id: "mystery-sub",
          provider: "mystery-vendor",
          displayName: "Mystery Sub",
          iconKey: "claude",
          authMethods: [],
          plans: [],
        },
      ],
    };
    expect(resolveProviderIcon(missingProvider)).toBeUndefined();
    expect(resolveProviderIcon({ iconKey: "toString" })).toBeUndefined();

    // Offering without its own asset falls back to same provider's iconKey, or undefined if neither exists.
    const offeringWithoutKey: PublicOfferingDescriptor = {
      id: "google-extra",
      provider: "google",
      displayName: "Google Extra",
      authMethods: [],
      plans: [],
    };
    expect(resolveOfferingIcon(offeringWithoutKey, googleProvider)).toMatch(/google\.svg$/);
    expect(resolveOfferingIcon(offeringWithoutKey, missingProvider)).toBeUndefined();

    const mark = mount(ProviderMark, {
      props: {
        name: missingProvider.displayName,
        icon: resolveProviderIcon(missingProvider),
      },
    });
    expect(mark.classes()).toContain("is-fallback");
    expect(mark.text()).toBe("M");
    expect(mark.find("img").exists()).toBe(false);
    mark.unmount();
  });

  it("resolves default New API icon for new-api template custom providers and respects custom overrides", () => {
    expect(resolveCustomProviderIcon({ templateKind: "new-api", icon: null })).toMatch(
      /newapi\.png$/,
    );
    expect(resolveCustomProviderIcon({ templateKind: "new-api", icon: "   " })).toMatch(
      /newapi\.png$/,
    );
    expect(
      resolveCustomProviderIcon({
        templateKind: "new-api",
        icon: "https://example.com/custom.svg",
      }),
    ).toBe("https://example.com/custom.svg");
    expect(resolveCustomProviderIcon({ templateKind: "generic", icon: null })).toBeUndefined();
    expect(
      resolveCustomProviderIcon({
        templateKind: "generic",
        icon: "https://example.com/generic.png",
      }),
    ).toBe("https://example.com/generic.png");
  });

  it("keeps all bundled SVG icon assets XML-valid without '--' inside XML comments", () => {
    const iconDir = join(dirname(fileURLToPath(import.meta.url)), "../src/assets/icon");
    const svgFiles = readdirSync(iconDir).filter((file) => file.endsWith(".svg"));
    expect(svgFiles.length).toBeGreaterThan(0);

    for (const file of svgFiles) {
      const content = readFileSync(join(iconDir, file), "utf8");
      const comments = [...content.matchAll(/<!--([\s\S]*?)-->/g)];
      for (const match of comments) {
        const body = match[1] ?? "";
        expect(body, `${file} XML comment must not contain '--'`).not.toContain("--");
        expect(body.endsWith("-"), `${file} XML comment must not end with '-'`).toBe(false);
      }
      expect(content, `${file} should contain an <svg> root with viewBox`).toMatch(
        /<svg\b[^>]*\bviewBox="[^"]+"/,
      );
      expect(content.trim(), `${file} should end with </svg>`).toMatch(/<\/svg>$/);
    }
  });
});

describe("StartupUpgradeOverlay", () => {
  it("renders ZCode minimal cardless splash with indeterminate progress bar in initializing phase", () => {
    const wrapper = mount(StartupUpgradeOverlay, {
      props: {
        brand: { name: "PolyQuota" },
        status: makeStatus({
          phase: "initializing",
          total: 0,
          completed: 0,
          percent: 0,
          currentLabel: "",
        }),
      },
    });

    expect(wrapper.find(".startup-upgrade-overlay").classes()).toContain("is-splash");
    expect(wrapper.find(".startup-splash-icon").exists()).toBe(true);
    expect(wrapper.find(".startup-heading-slot").exists()).toBe(false);
    expect(wrapper.find(".startup-upgrade-progress-meta").exists()).toBe(false);
    expect(wrapper.find(".startup-details-slot").exists()).toBe(false);
    const bar = wrapper.get('[role="progressbar"]');
    expect(bar.attributes("aria-busy")).toBe("true");
    expect(bar.attributes("aria-valuenow")).toBeUndefined();
    expect(wrapper.get(".startup-upgrade-progress-fill").classes()).toContain("is-indeterminate");
    wrapper.unmount();
  });

  it("updates ARIA progress and tabular count as completed increments out of 24, then holds 350ms and fades out over 400ms", async () => {
    vi.useFakeTimers();
    mockReducedMotion(false);

    const wrapper = mount(StartupUpgradeOverlay, {
      props: {
        brand: { name: "GraphAgent" },
        status: makeStatus({
          phase: "upgrading",
          total: 24,
          completed: 6,
          percent: 25,
          currentLabel: "正在全量升级业务库账号…",
        }),
      },
    });

    const bar = wrapper.get('[role="progressbar"]');
    expect(bar.attributes("aria-valuemin")).toBe("0");
    expect(bar.attributes("aria-valuemax")).toBe("24");
    expect(bar.attributes("aria-valuenow")).toBe("6");
    expect(wrapper.get(".startup-upgrade-progress-count").classes()).toContain("tabular-nums");
    expect(wrapper.get(".startup-upgrade-progress-count").text()).toContain("6 / 24 条");
    expect(wrapper.get(".startup-upgrade-progress-count").text()).toContain("25%");
    expect(wrapper.get(".startup-upgrade-progress-fill").attributes("style")).toContain(
      "width: 25%",
    );

    await wrapper.setProps({
      status: makeStatus({
        phase: "upgrading",
        total: 24,
        completed: 18,
        percent: 75,
        currentLabel: "正在升级共享凭据…",
      }),
    });
    expect(bar.attributes("aria-valuenow")).toBe("18");
    expect(wrapper.get(".startup-upgrade-progress-count").text()).toContain("18 / 24 条");
    expect(wrapper.get(".startup-upgrade-progress-count").text()).toContain("75%");

    await wrapper.setProps({
      status: makeStatus({
        phase: "completed",
        total: 24,
        completed: 24,
        percent: 100,
        currentLabel: "全部 24 条数据升级完成",
      }),
    });
    expect(wrapper.get(".startup-upgrade-progress-fill").classes()).toContain("is-done");
    expect(wrapper.get(".startup-upgrade-progress-count").text()).toContain("24 / 24 条");
    expect(wrapper.get(".startup-upgrade-progress-count").text()).toContain("100%");
    expect(wrapper.find(".startup-upgrade-overlay").classes()).not.toContain("is-fading");

    // Hold completed state for 350ms
    vi.advanceTimersByTime(349);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(true);
    expect(wrapper.find(".startup-upgrade-overlay").classes()).not.toContain("is-fading");
    expect(wrapper.emitted("reveal")).toBeUndefined();

    vi.advanceTimersByTime(1);
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted("reveal")).toHaveLength(1);
    expect(wrapper.find(".startup-upgrade-overlay").classes()).toContain("is-fading");

    // Fade out over 400ms before unmounting
    vi.advanceTimersByTime(399);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(true);
    expect(wrapper.emitted("dismissed")).toBeUndefined();

    vi.advanceTimersByTime(1);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(false);
    expect(wrapper.emitted("dismissed")).toHaveLength(1);
    wrapper.unmount();
  });

  it("skips the 400ms fade-out transition under prefers-reduced-motion: reduce", async () => {
    vi.useFakeTimers();
    mockReducedMotion(true);

    const wrapper = mount(StartupUpgradeOverlay, {
      props: {
        brand: { name: "PolyQuota" },
        status: makeStatus({ phase: "upgrading", total: 24, completed: 12, percent: 50 }),
      },
    });

    await wrapper.setProps({
      status: makeStatus({ phase: "completed", total: 24, completed: 24, percent: 100 }),
    });

    vi.advanceTimersByTime(350);
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted("reveal")).toHaveLength(1);
    expect(wrapper.emitted("dismissed")).toHaveLength(1);
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(false);
    wrapper.unmount();
  });

  it("shows blocked broker-not-writable state with private switch on desktop and hides it on web", async () => {
    const desktopWrapper = mount(StartupUpgradeOverlay, {
      props: {
        brand: { name: "GraphAgent" },
        status: makeStatus({
          phase: "blocked",
          total: 24,
          completed: 0,
          percent: 0,
          currentLabel: "共享存储 Broker 不可写，已拒绝升级",
          error: {
            code: "broker-not-writable",
            message: "共享凭据 Broker 离线或缺少写入权限，本地数据未改动。",
            retryable: true,
            canSwitchToPrivate: true,
          },
        }),
      },
    });

    expect(desktopWrapper.get('[role="alert"]').text()).toContain("broker-not-writable");
    expect(desktopWrapper.get('[role="alert"]').text()).toContain("共享凭据 Broker 离线");
    const buttons = desktopWrapper.findAll(".startup-upgrade-actions button");
    expect(buttons.map((b) => b.text().trim())).toEqual(["退出应用", "切换到内置存储", "重试升级"]);

    await buttons[0]!.trigger("click");
    await buttons[1]!.trigger("click");
    await buttons[2]!.trigger("click");
    expect(desktopWrapper.emitted("exit")).toHaveLength(1);
    expect(desktopWrapper.emitted("switchToPrivate")).toHaveLength(1);
    expect(desktopWrapper.emitted("retry")).toHaveLength(1);
    desktopWrapper.unmount();

    const webWrapper = mount(StartupUpgradeOverlay, {
      props: {
        brand: { name: "GraphAgent" },
        status: makeStatus({
          phase: "blocked",
          total: 24,
          completed: 0,
          percent: 0,
          currentLabel: "共享存储 Broker 不可写，已拒绝升级",
          error: {
            code: "broker-not-writable",
            message: "Web 端仅支持共享存储，请恢复 Broker 写权限。",
            retryable: true,
            canSwitchToPrivate: false,
          },
        }),
      },
    });
    expect(
      webWrapper.findAll(".startup-upgrade-actions button").map((b) => b.text().trim()),
    ).toEqual(["退出应用", "重试升级"]);
    webWrapper.unmount();
  });

  it("shows rollback explanation, backup directory, retry and exit in failed state", async () => {
    const wrapper = mount(StartupUpgradeOverlay, {
      props: {
        brand: { name: "PolyQuota" },
        status: makeStatus({
          phase: "failed",
          total: 24,
          completed: 12,
          percent: 50,
          currentLabel: "写入本地数据库失败",
          backupDir: "provider-identity-v2-20261208-220000",
          error: {
            code: "migration-failed",
            message: "检测到账号唯一键冲突",
            retryable: true,
          },
        }),
      },
    });

    const alert = wrapper.get('[role="alert"]').text();
    expect(alert).toContain("检测到账号唯一键冲突");
    expect(alert).toContain("已自动回滚本地事务");
    expect(alert).toContain("provider-identity-v2-20261208-220000");
    const buttons = wrapper.findAll(".startup-upgrade-actions button");
    expect(buttons.map((b) => b.text().trim())).toEqual(["退出应用", "重试升级"]);
    await buttons[1]!.trigger("click");
    expect(wrapper.emitted("retry")).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("StartupGate", () => {
  it("shows minimal splash during initializing and prepare, then reveals home and fades out over 240ms", async () => {
    vi.useFakeTimers();
    mockReducedMotion(false);

    let resolveStatus!: (res: ServiceResult<StartupUpgradeStatus>) => void;
    let resolvePrepare!: () => void;
    const service: IStartupUpgradeService = {
      getStatus: vi.fn(
        () =>
          new Promise<ServiceResult<StartupUpgradeStatus>>((resolve) => {
            resolveStatus = resolve;
          }),
      ),
      retry: vi.fn(),
      subscribe: vi.fn(() => () => {}),
    };
    const prepare = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvePrepare = resolve;
        }),
    );

    const wrapper = mount(StartupGate, {
      props: { brand: { name: "PolyQuota" }, prepare },
      slots: { default: "<main class='home-shell'>Home Ready</main>" },
      global: { provide: { [startupUpgradeServiceKey as symbol]: service } },
    });

    // Immediately shows minimal splash while startup status is still loading
    expect(wrapper.find(".home-shell").exists()).toBe(false);
    expect(wrapper.find(".startup-upgrade-overlay").classes()).toContain("is-splash");
    expect(wrapper.get(".startup-upgrade-progress-fill").classes()).toContain("is-indeterminate");

    // Backend reports idle -> keeps minimal splash while prepare() runs
    resolveStatus({
      ok: true,
      value: makeStatus({
        phase: "idle",
        total: 0,
        completed: 0,
        percent: 100,
        currentLabel: "",
      }),
    });
    await flushPromises();
    expect(prepare).toHaveBeenCalledOnce();
    expect(wrapper.find(".home-shell").exists()).toBe(false);
    expect(wrapper.find(".startup-upgrade-overlay").classes()).toContain("is-splash");

    // Prepare finishes -> reveals home underneath and fades out over 240ms
    resolvePrepare();
    await flushPromises();
    expect(wrapper.find(".home-shell").exists()).toBe(true);
    expect(wrapper.emitted("ready")).toHaveLength(1);
    expect(wrapper.find(".startup-upgrade-overlay").classes()).toContain("is-fading");
    expect(wrapper.find(".startup-upgrade-overlay").classes()).toContain("is-fast-fade");

    vi.advanceTimersByTime(239);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(true);

    vi.advanceTimersByTime(1);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(false);
    wrapper.unmount();
  });

  it("expands error details below bar when prepare fails, keeps home unmounted, and recovers on retry", async () => {
    vi.useFakeTimers();
    mockReducedMotion(true);

    const exit = vi.fn(async (): Promise<ServiceResult<void>> => ({ ok: true, value: undefined }));
    const service: IStartupUpgradeService = {
      getStatus: vi.fn(
        async (): Promise<ServiceResult<StartupUpgradeStatus>> => ({
          ok: true,
          value: makeStatus({
            phase: "idle",
            total: 0,
            completed: 0,
            percent: 100,
            currentLabel: "",
          }),
        }),
      ),
      retry: vi.fn(),
      exit,
      subscribe: vi.fn(() => () => {}),
    };
    let attempts = 0;
    const prepare = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("首屏快照加载失败");
      }
    });

    const wrapper = mount(StartupGate, {
      props: { brand: { name: "GraphAgent" }, service, prepare },
      slots: { default: "<main class='home-shell'>Home Ready</main>" },
    });
    await flushPromises();

    expect(wrapper.find(".home-shell").exists()).toBe(false);
    expect(wrapper.get('[role="alert"]').text()).toContain("startup-init-failed");
    expect(wrapper.get('[role="alert"]').text()).toContain("首屏快照加载失败");

    // Retry re-runs prepare without calling backend retry
    const retryBtn = wrapper.findAll("button").find((b) => b.text().trim() === "重试")!;
    await retryBtn.trigger("click");
    await flushPromises();

    expect(service.retry).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(wrapper.find(".home-shell").exists()).toBe(true);
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(false);
    wrapper.unmount();
  });

  it("gates home slot until completed hold elapses, supports retry from failed, and opens recovery slot on blocked", async () => {
    vi.useFakeTimers();
    mockReducedMotion(false);

    let listener: ((status: StartupUpgradeStatus) => void) | undefined;
    const retry = vi.fn(
      async (): Promise<ServiceResult<StartupUpgradeStatus>> => ({
        ok: true,
        value: makeStatus({ phase: "upgrading", total: 24, completed: 12, percent: 50 }),
      }),
    );
    const service: IStartupUpgradeService = {
      getStatus: vi.fn(
        async (): Promise<ServiceResult<StartupUpgradeStatus>> => ({
          ok: true,
          value: makeStatus({
            phase: "blocked",
            total: 24,
            completed: 0,
            percent: 0,
            error: {
              code: "broker-not-writable",
              message: "Broker 不可写",
              retryable: true,
              canSwitchToPrivate: true,
            },
          }),
        }),
      ),
      retry,
      subscribe: vi.fn((cb) => {
        listener = cb;
        return () => {
          listener = undefined;
        };
      }),
    };

    const wrapper = mount(StartupGate, {
      props: { brand: { name: "GraphAgent" }, service },
      slots: {
        default: "<main class='home-shell'>GraphAgent Home</main>",
        recovery:
          "<template #recovery='{ back }'><section class='recovery-view'><button class='back-btn' @click='back'>Done</button></section></template>",
      },
    });
    await flushPromises();

    expect(wrapper.find(".home-shell").exists()).toBe(false);
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(true);

    // Open recovery slot on switchToPrivate
    const switchBtn = wrapper.findAll("button").find((b) => b.text().trim() === "切换到内置存储")!;
    await switchBtn.trigger("click");
    expect(wrapper.find(".recovery-view").exists()).toBe(true);
    await wrapper.get(".back-btn").trigger("click");
    expect(wrapper.find(".recovery-view").exists()).toBe(false);
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(true);

    // Retry upgrade
    const retryBtn = wrapper.findAll("button").find((b) => b.text().trim() === "重试升级")!;
    await retryBtn.trigger("click");
    await flushPromises();
    expect(retry).toHaveBeenCalledOnce();
    expect(wrapper.find(".home-shell").exists()).toBe(false);

    // Receive completed over SSE
    listener?.(makeStatus({ phase: "completed", total: 24, completed: 24, percent: 100 }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".home-shell").exists()).toBe(false);

    // After 350ms hold -> home mounts under fading overlay
    vi.advanceTimersByTime(350);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".home-shell").exists()).toBe(true);
    expect(wrapper.emitted("ready")).toHaveLength(1);
    expect(wrapper.find(".startup-upgrade-overlay").classes()).toContain("is-fading");

    // After 400ms fade -> overlay unmounts
    vi.advanceTimersByTime(400);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(false);
    expect(wrapper.find(".home-shell").exists()).toBe(true);
    wrapper.unmount();
  });
});
