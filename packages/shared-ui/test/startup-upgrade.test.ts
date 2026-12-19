import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  IStartupUpgradeService,
  ServiceResult,
  StartupUpgradeStatus,
} from "@astra-conductor/contract/common";
import { StartupGate } from "../src/index";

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

describe("StartupGate", () => {
  it("opens the recovery slot from the blocked overlay and returns to it on back", async () => {
    const service: IStartupUpgradeService = {
      getStatus: vi.fn(
        async (): Promise<ServiceResult<StartupUpgradeStatus>> => ({
          ok: true,
          value: makeStatus({
            phase: "blocked",
            error: {
              code: "broker-not-writable",
              message: "Broker 不可写",
              retryable: true,
              canSwitchToPrivate: true,
            },
          }),
        }),
      ),
      retry: vi.fn(),
      subscribe: vi.fn(() => () => {}),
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

    const switchBtn = wrapper
      .findAll("button")
      .find(b => b.text().trim() === "切换到内置存储")!;
    await switchBtn.trigger("click");
    expect(wrapper.find(".recovery-view").exists()).toBe(true);

    await wrapper.get(".back-btn").trigger("click");
    expect(wrapper.find(".recovery-view").exists()).toBe(false);
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(true);
    expect(wrapper.find(".home-shell").exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps home gated while the upgrade runs and unlocks it once the upgrade completes", async () => {
    vi.useFakeTimers();

    let listener: ((status: StartupUpgradeStatus) => void) | undefined;
    const service: IStartupUpgradeService = {
      getStatus: vi.fn(
        async (): Promise<ServiceResult<StartupUpgradeStatus>> => ({
          ok: true,
          value: makeStatus({ completed: 12, percent: 50 }),
        }),
      ),
      retry: vi.fn(),
      subscribe: vi.fn(cb => {
        listener = cb;
        return () => {
          listener = undefined;
        };
      }),
    };

    const wrapper = mount(StartupGate, {
      props: { brand: { name: "GraphAgent" }, service },
      slots: { default: "<main class='home-shell'>GraphAgent Home</main>" },
    });
    await flushPromises();
    expect(wrapper.find(".home-shell").exists()).toBe(false);
    expect(wrapper.emitted("ready")).toBeUndefined();

    listener?.(makeStatus({ phase: "completed", completed: 24, percent: 100 }));
    await flushPromises();

    // 完成态的停留与淡出结束后才解锁主界面；这里只跑完定时器，不卡具体帧。
    await vi.runAllTimersAsync();
    await flushPromises();
    expect(wrapper.find(".home-shell").exists()).toBe(true);
    expect(wrapper.emitted("ready")).toHaveLength(1);
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(false);
    wrapper.unmount();
  });

  it("expands error details below bar when prepare fails, keeps home unmounted, and recovers on retry", async () => {
    vi.useFakeTimers();
    mockReducedMotion(true);

    const exit = vi.fn(
      async (): Promise<ServiceResult<void>> => ({ ok: true, value: undefined }),
    );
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
    const retryBtn = wrapper.findAll("button").find(b => b.text().trim() === "重试")!;
    await retryBtn.trigger("click");
    await flushPromises();

    expect(service.retry).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(wrapper.find(".home-shell").exists()).toBe(true);
    expect(wrapper.find(".startup-upgrade-overlay").exists()).toBe(false);
    wrapper.unmount();
  });
});
