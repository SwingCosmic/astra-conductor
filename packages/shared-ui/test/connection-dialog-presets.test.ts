import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import type {
  OfferingRouteConfig,
  PublicConnection,
  ServiceResult,
} from "@astra-conductor/contract/common";
import ConnectionDialog from "../src/providers/ConnectionDialog.vue";
import { providerServiceKey } from "../src/ports/services";

const baseContext = { instanceId: "inst-1", contextId: "ctx-1" };

const apiKeyRouteConfig: OfferingRouteConfig = {
  mode: "editable",
  groupByFamily: true,
  allowedProtocols: ["openai-chat", "openai-responses", "anthropic-messages"],
  defaults: [
    {
      protocol: "openai-chat",
      baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1",
    },
    {
      protocol: "openai-responses",
      baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1",
    },
    {
      protocol: "anthropic-messages",
      baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/apps/anthropic/v1",
      protocolVersion: "2023-06-01",
    },
  ],
  routePresets: [
    {
      key: "qianwen:cn-beijing",
      label: "千问AI平台 · 华北 2（北京）",
      group: "qianwen",
      groupLabel: "千问AI平台",
      groupIconKey: "qwen",
      groupHint: "可用的地域更广",
      hint: "可用的地域更广",
      region: "cn-beijing",
      regionLabel: "华北 2（北京）",
      defaultHost: "cn-beijing.maas.qianwenaiapi.com",
      routes: [
        {
          protocol: "openai-chat",
          basePath: "/compatible-mode/v1",
          baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1",
        },
        {
          protocol: "openai-responses",
          basePath: "/compatible-mode/v1",
          baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1",
        },
        {
          protocol: "anthropic-messages",
          basePath: "/apps/anthropic/v1",
          baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/apps/anthropic/v1",
          protocolVersion: "2023-06-01",
        },
      ],
    },
    {
      key: "bailian:cn-beijing",
      label: "阿里云百炼 · 华北 2（北京）",
      group: "bailian",
      groupLabel: "阿里云百炼",
      groupIconKey: "alibaba",
      region: "cn-beijing",
      regionLabel: "华北 2（北京）",
      defaultHost: "dashscope.aliyuncs.com",
      workspaceHostSuffix: "cn-beijing.maas.aliyuncs.com",
      routes: [
        {
          protocol: "openai-chat",
          basePath: "/compatible-mode/v1",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        },
        {
          protocol: "openai-responses",
          basePath: "/compatible-mode/v1",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        },
        {
          protocol: "anthropic-messages",
          basePath: "/apps/anthropic/v1",
          baseUrl: "https://dashscope.aliyuncs.com/apps/anthropic/v1",
          protocolVersion: "2023-06-01",
        },
      ],
    },
    {
      key: "bailian:ap-northeast-1",
      label: "阿里云百炼 · 日本（东京）",
      group: "bailian",
      groupLabel: "阿里云百炼",
      groupIconKey: "alibaba",
      region: "ap-northeast-1",
      regionLabel: "日本（东京）",
      workspaceHostSuffix: "ap-northeast-1.maas.aliyuncs.com",
      routes: [
        { protocol: "openai-chat", basePath: "/compatible-mode/v1" },
        { protocol: "openai-responses", basePath: "/compatible-mode/v1" },
        {
          protocol: "anthropic-messages",
          basePath: "/apps/anthropic/v1",
          protocolVersion: "2023-06-01",
        },
      ],
    },
    {
      key: "qianwen:eu-central-1",
      label: "千问AI平台 · 德国（法兰克福）",
      group: "qianwen",
      groupLabel: "千问AI平台",
      groupIconKey: "qwen",
      groupHint: "可用的地域更广",
      hint: "可用的地域更广",
      region: "eu-central-1",
      regionLabel: "德国（法兰克福）",
      regionDisabled: true,
      disabled: true,
      defaultHost: "eu-central-1.maas.qianwenaiapi.com",
      routes: [
        {
          protocol: "openai-chat",
          basePath: "/compatible-mode/v1",
          baseUrl: "https://eu-central-1.maas.qianwenaiapi.com/compatible-mode/v1",
        },
      ],
    },
  ],
};

const tokenPlanRouteConfig: OfferingRouteConfig = {
  mode: "preset-only",
  allowKeyReuseAcrossPresets: true,
  allowedProtocols: ["openai-chat", "openai-responses", "anthropic-messages"],
  defaults: [
    {
      protocol: "openai-chat",
      baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
    },
    {
      protocol: "openai-responses",
      baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
    },
    {
      protocol: "anthropic-messages",
      baseUrl: "https://token-plan.maas.qianwenaiapi.com/apps/anthropic/v1",
      protocolVersion: "2023-06-01",
    },
  ],
  routePresets: [
    {
      key: "qianwen:cn-beijing",
      label: "千问AI平台 · 华北 2（北京）",
      group: "qianwen",
      groupLabel: "千问AI平台",
      groupIconKey: "qwen",
      region: "cn-beijing",
      regionLabel: "华北 2（北京）",
      defaultHost: "token-plan.maas.qianwenaiapi.com",
      routes: [
        {
          protocol: "openai-chat",
          basePath: "/compatible-mode/v1",
          baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
        },
        {
          protocol: "openai-responses",
          basePath: "/compatible-mode/v1",
          baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
        },
        {
          protocol: "anthropic-messages",
          basePath: "/apps/anthropic/v1",
          baseUrl: "https://token-plan.maas.qianwenaiapi.com/apps/anthropic/v1",
          protocolVersion: "2023-06-01",
        },
      ],
    },
    {
      key: "bailian:cn-beijing",
      label: "阿里云百炼 · 华北 2（北京）",
      group: "bailian",
      groupLabel: "阿里云百炼",
      groupIconKey: "alibaba",
      region: "cn-beijing",
      regionLabel: "华北 2（北京）",
      defaultHost: "token-plan.cn-beijing.maas.aliyuncs.com",
      routes: [
        {
          protocol: "openai-chat",
          basePath: "/compatible-mode/v1",
          baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
        },
        {
          protocol: "openai-responses",
          basePath: "/compatible-mode/v1",
          baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
        },
        {
          protocol: "anthropic-messages",
          basePath: "/apps/anthropic/v1",
          baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1",
          protocolVersion: "2023-06-01",
        },
      ],
    },
  ],
};

function makeService(overrides: Record<string, unknown> = {}) {
  return {
    createConnection: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    editConnection: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    getConnection: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    ...overrides,
  };
}

describe("ConnectionDialog routePresets and preset-only UI", () => {
  it("defaults to Qianwen Beijing, renders disabled options, and requires workspace host for Bailian Tokyo", async () => {
    const service = makeService();
    const wrapper = mount(ConnectionDialog, {
      props: {
        context: baseContext,
        providerId: "alibaba",
        offeringId: "aliyun-api-key",
        routeConfig: apiKeyRouteConfig,
      },
      global: { provide: { [providerServiceKey as symbol]: service } },
    });

    // Default selected group is qianwen, region is cn-beijing
    expect(wrapper.find('[data-preset-group="qianwen"]').attributes("aria-pressed")).toBe(
      "true",
    );
    expect(
      wrapper.find('[data-preset-region="cn-beijing"]').attributes("aria-pressed"),
    ).toBe("true");
    expect(
      wrapper
        .get('[data-preset-group="qianwen"] [data-hint-icon="true"]')
        .attributes("title"),
    ).toBe("可用的地域更广");
    expect(wrapper.get('[data-selected-address-hint="true"]').text()).toContain(
      "可用的地域更广",
    );
    // Disabled region is visible but disabled
    expect(
      wrapper.find('[data-preset-region="eu-central-1"]').attributes("disabled"),
    ).toBeDefined();

    // Switch to Bailian -> Tokyo (no defaultHost -> workspace host required)
    await wrapper.find('[data-preset-group="bailian"]').trigger("click");
    expect(wrapper.find('[data-selected-address-hint="true"]').exists()).toBe(false);
    await wrapper.find('[data-preset-region="ap-northeast-1"]').trigger("click");

    await wrapper.find("#connection-name").setValue("Bailian Tokyo");
    await wrapper.find("#connection-key").setValue("sk-tokyo-key");

    const submitBtn = wrapper.find('button[type="submit"]');
    expect(submitBtn.attributes("disabled")).toBeDefined();

    // Fake suffix still disabled
    await wrapper
      .find("#connection-workspace-host")
      .setValue("ws01.ap-northeast-1.maas.aliyuncs.com.evil.com");
    expect(submitBtn.attributes("disabled")).toBeDefined();

    // Valid single-label workspace host enables submit and populates URLs
    await wrapper
      .find("#connection-workspace-host")
      .setValue("ws01.ap-northeast-1.maas.aliyuncs.com");
    expect(submitBtn.attributes("disabled")).toBeUndefined();

    // Switching region after manual workspace host prompts confirmation; canceling preserves it
    await wrapper.find('[data-preset-region="cn-beijing"]').trigger("click");
    expect(wrapper.find(".preset-confirm-bar").exists()).toBe(true);
    await wrapper.find(".preset-confirm-bar .outline-action").trigger("click");
    expect(
      (wrapper.find("#connection-workspace-host").element as HTMLInputElement).value,
    ).toBe("ws01.ap-northeast-1.maas.aliyuncs.com");

    // Submit
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(service.createConnection).toHaveBeenCalledTimes(1);
    const payload = service.createConnection.mock.calls[0]![0];
    expect(payload.routes.map((r: { baseUrl: string }) => r.baseUrl)).toEqual([
      "https://ws01.ap-northeast-1.maas.aliyuncs.com/compatible-mode/v1",
      "https://ws01.ap-northeast-1.maas.aliyuncs.com/compatible-mode/v1",
      "https://ws01.ap-northeast-1.maas.aliyuncs.com/apps/anthropic/v1",
    ]);
  });

  it("renders Token Plan presets without a region selector, address hint or manual URL inputs", async () => {
    const service = makeService();
    const wrapper = mount(ConnectionDialog, {
      props: {
        context: baseContext,
        providerId: "alibaba",
        offeringId: "aliyun-token-plan",
        routeConfig: tokenPlanRouteConfig,
      },
      global: { provide: { [providerServiceKey as symbol]: service } },
    });

    // No region selector and no editable URL inputs
    expect(wrapper.find('[aria-label="地域"]').exists()).toBe(false);
    expect(wrapper.find('input[type="url"]').exists()).toBe(false);

    expect(wrapper.find('[data-hint-icon="true"]').exists()).toBe(false);
    expect(wrapper.find('[data-selected-address-hint="true"]').exists()).toBe(false);

    // Switching to Bailian keeps the draft key (allowKeyReuseAcrossPresets).
    await wrapper.find("#connection-name").setValue("My Token Plan");
    await wrapper.find("#connection-key").setValue("sk-sp-shared-token-key");
    await wrapper.find('[data-preset-group="bailian"]').trigger("click");

    expect(wrapper.find('[data-selected-address-hint="true"]').exists()).toBe(false);
    expect((wrapper.find("#connection-key").element as HTMLInputElement).value).toBe(
      "sk-sp-shared-token-key",
    );
    expect(wrapper.find('[data-preset-only-host="true"]').text()).toContain(
      "token-plan.cn-beijing.maas.aliyuncs.com",
    );
    expect(service.createConnection).not.toHaveBeenCalled();

    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(service.createConnection).toHaveBeenCalledTimes(1);
    const payload = service.createConnection.mock.calls[0]![0];
    expect(payload.routes[0].baseUrl).toBe(
      "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    );
  });

  it("preserves unmatched saved routes on edit without overwriting to Beijing", async () => {
    const savedConn: ServiceResult<PublicConnection> = {
      ok: true,
      value: {
        ...baseContext,
        accountId: "acc-old",
        providerId: "alibaba",
        offeringId: "aliyun-api-key",
        displayName: "Removed Region",
        recordRevision: "rev-1",
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://us-west-1.maas.qianwenaiapi.com/compatible-mode/v1",
            protocolVersion: null,
            bindingRevision: "b1",
          },
        ],
      },
    };
    const service = makeService({
      getConnection: vi.fn().mockResolvedValue(savedConn),
    });
    const wrapper = mount(ConnectionDialog, {
      props: {
        context: baseContext,
        accountId: "acc-old",
        providerId: "alibaba",
        offeringId: "aliyun-api-key",
        routeConfig: apiKeyRouteConfig,
      },
      global: { provide: { [providerServiceKey as symbol]: service } },
    });
    await flushPromises();

    expect(wrapper.find(".preset-warning").text()).toContain("保留原地址显示");
    expect((wrapper.find("#route-family-openai").element as HTMLInputElement).value).toBe(
      "https://us-west-1.maas.qianwenaiapi.com/compatible-mode/v1",
    );
    expect(wrapper.find('button[type="submit"]').attributes("disabled")).toBeDefined();
  });

  it("does not show region selector for fixed-route offerings (Coding Plan, BigModel, Z.ai)", () => {
    const fixedConfig: OfferingRouteConfig = {
      mode: "fixed",
      allowedProtocols: ["openai-chat", "anthropic-messages"],
      defaults: [
        { protocol: "openai-chat", baseUrl: "https://coding.dashscope.aliyuncs.com/v1" },
        {
          protocol: "anthropic-messages",
          baseUrl: "https://coding.dashscope.aliyuncs.com/apps/anthropic/v1",
          protocolVersion: "2023-06-01",
        },
      ],
    };
    const wrapper = mount(ConnectionDialog, {
      props: {
        context: baseContext,
        providerId: "alibaba",
        offeringId: "aliyun-coding-plan",
        routeConfig: fixedConfig,
      },
      global: { provide: { [providerServiceKey as symbol]: makeService() } },
    });
    expect(wrapper.find('[aria-label="地域"]').exists()).toBe(false);
    expect(wrapper.find('[aria-label="服务地址"]').exists()).toBe(false);
  });
});
