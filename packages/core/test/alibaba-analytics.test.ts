import { afterEach, describe, expect, it, vi } from "vitest";
import { validateAnalyticsData } from "@astra-conductor/contract/common";
import { validateAnalyticsDefinition } from "../src/analytics/validation.js";
import {
  CoreServices,
  CredentialVault,
  MemoryStorage,
  ProviderRegistry,
  RefreshCoordinator,
  type Account,
  type CredentialCipherPort,
  type CredentialEnvelope,
  type UsageSnapshot,
} from "../src/internal.js";
import {
  ALIBABA_CLIENT_USER_AGENT,
  ALIBABA_EXPIRY_WARNING_LEAD_MS,
  QIANWEN_CLI_IDENTITY,
  QIANWEN_CLI_USER_AGENT,
  createAlibabaProvider,
} from "../src/providers/alibaba/index.js";
import { QIANWEN_FLAT_API_URL } from "../src/providers/alibaba/qianwen-management-api.js";
import {
  QIANWEN_ANALYTICS_MAX_BYTES,
  QIANWEN_MONITOR_API,
  downloadQianwenMonitorOssJson,
  fetchQianwenMonitorSeries,
  loadQianwenPersonalModelOptions,
  unwrapQianwenMonitorEnvelope,
  validateQianwenOssUrl,
} from "../src/providers/alibaba/analytics-api.js";
import {
  QIANWEN_ANALYTICS_TIME_ZONE,
  QIANWEN_ANALYTICS_WINDOWS,
  QIANWEN_DEFAULT_WINDOW_ID,
  mapQianwenMonitorData,
  resolveQianwenWindowRange,
  shanghaiDayStartMs,
} from "../src/providers/alibaba/analytics-mapper.js";
import {
  QIANWEN_GATEWAY_ROOT,
  QIANWEN_GATEWAY_PATH,
} from "../src/protocols/qianwen/gateway.js";
import { httpServices } from "./service-helpers.js";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const PRESENTATION = { userAgent: "astra-conductor" };
const CATALOG_URL = `${QIANWEN_GATEWAY_ROOT}/${QIANWEN_GATEWAY_PATH}`;

interface RecordedCall {
  url: URL;
  method: string;
  headers: Headers;
  body: string;
  redirect?: RequestInit["redirect"];
  credentials?: RequestInit["credentials"];
}

function createRecorder(
  respond: (call: RecordedCall, signal?: AbortSignal) => Response | Promise<Response>,
) {
  const calls: RecordedCall[] = [];
  const fetchImpl = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const call: RecordedCall = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
      redirect: init?.redirect,
      credentials: init?.credentials,
    };
    calls.push(call);
    return respond(call, init?.signal ?? undefined);
  };
  return { fetch: fetchImpl as typeof fetch, calls };
}

function monitorEnvelope(
  data: unknown,
  overrides: {
    outerCode?: string;
    gatewaySuccess?: boolean;
    gatewayErrorCode?: string;
    ret?: unknown;
    businessSuccess?: boolean;
    businessCode?: string;
    businessErrorCode?: string;
  } = {},
) {
  return {
    code: overrides.outerCode ?? "200",
    data: {
      success: overrides.gatewaySuccess ?? true,
      ...(overrides.gatewayErrorCode !== undefined
        ? { errorCode: overrides.gatewayErrorCode }
        : {}),
      DataV2: {
        ret: overrides.ret ?? ["SUCCESS::调用成功"],
        data: {
          success: overrides.businessSuccess ?? true,
          ...(overrides.businessCode !== undefined
            ? { code: overrides.businessCode }
            : {}),
          ...(overrides.businessErrorCode !== undefined
            ? { errorCode: overrides.businessErrorCode }
            : {}),
          data,
        },
      },
    },
  };
}

function makeSeries(
  usageType: string,
  unit: string,
  step: number,
  points: { timestamp: number; value: number }[],
  overrides: Record<string, unknown> = {},
) {
  return {
    metricName: "model_usage",
    aggMethod: "sum",
    step,
    labels: { usage_type: usageType, unit },
    points,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("qianwen analytics API and OSS downloader", () => {
  it("constructs the exact getModelMonitorDataWithOss Flat API request with and without models", async () => {
    const http = createRecorder(() => Response.json(monitorEnvelope({ originData: [] })));
    const startTimeMs = Date.parse("2026-12-20T16:00:00.000Z");
    const endTimeMs = Date.parse("2026-12-27T16:00:00.000Z");

    const allResult = await fetchQianwenMonitorSeries(
      {
        startTimeMs,
        endTimeMs,
        stepSec: 86_400,
        accessToken: "secret-mgmt-token",
      },
      http.fetch,
      PRESENTATION,
    );
    expect(allResult).toEqual([]);
    expect(http.calls).toHaveLength(1);
    const first = http.calls[0]!;
    expect(first.url.toString()).toBe(QIANWEN_FLAT_API_URL);
    expect(first.headers.get("authorization")).toBe("Bearer secret-mgmt-token");
    expect(first.headers.get("user-agent")).toBe("astra-conductor");

    const parsedBody = JSON.parse(first.body) as {
      product: string;
      action: string;
      region: string;
      params: { Api: string; V: string; Data: string };
    };
    expect(parsedBody.product).toBe("sfm_bailian");
    expect(parsedBody.action).toBe("BroadScopeAspnGateway");
    expect(parsedBody.region).toBe("cn-beijing");
    expect(parsedBody.params.Api).toBe(QIANWEN_MONITOR_API);
    expect(parsedBody.params.V).toBe("1.0");
    const parsedData = JSON.parse(parsedBody.params.Data) as {
      cornerstoneParam: Record<string, unknown>;
      reqDTO: Record<string, unknown>;
    };
    expect(parsedData.cornerstoneParam).toEqual({
      domain: "cli.qianwenai.com",
      consoleSite: "QIANWENAI",
      console: "ONE_CONSOLE",
      xsp_lang: "zh-CN",
      protocol: "V2",
      productCode: "p_efm",
    });
    expect(parsedData.reqDTO).toEqual({
      productMode: "TokenPlanPersonal",
      startTime: startTimeMs,
      endTime: endTimeMs,
      step: 86_400,
      metricFilters: [{ aggMethod: "sum", metricName: "model_usage" }],
    });
    expect(parsedData.reqDTO).not.toHaveProperty("models");

    await fetchQianwenMonitorSeries(
      {
        startTimeMs,
        endTimeMs,
        stepSec: 86_400,
        models: ["qwen3-max"],
        accessToken: "secret-mgmt-token",
      },
      http.fetch,
      PRESENTATION,
    );
    const secondBody = JSON.parse(http.calls[1]!.body) as {
      params: { Data: string };
    };
    expect(JSON.parse(secondBody.params.Data).reqDTO.models).toEqual(["qwen3-max"]);
  });

  it("validates 3-layer envelopes, classifies auth errors, and rejects conflicts/missing/malformed payloads", () => {
    expect(
      unwrapQianwenMonitorEnvelope(monitorEnvelope({ originData: [] }).data),
    ).toEqual({ kind: "inline", data: [] });

    expect(
      unwrapQianwenMonitorEnvelope(
        monitorEnvelope({
          originData: [],
          dataDownloadUrl: "https://telemetry.oss-cn-beijing.aliyuncs.com/r.json?sig=1",
        }).data,
      ),
    ).toEqual({
      kind: "oss",
      downloadUrl: "https://telemetry.oss-cn-beijing.aliyuncs.com/r.json?sig=1",
    });

    // Auth error in DataV2.ret
    expect(() =>
      unwrapQianwenMonitorEnvelope(
        monitorEnvelope({}, { ret: ["FAIL_SYS_SESSION_EXPIRED::secret-detail"] }).data,
      ),
    ).toThrow(expect.objectContaining({ code: "authentication" }));

    // Auth error in gateway
    expect(() =>
      unwrapQianwenMonitorEnvelope(
        monitorEnvelope(
          {},
          { gatewaySuccess: false, gatewayErrorCode: "BailianGateway.Login.NotLogined" },
        ).data,
      ),
    ).toThrow(expect.objectContaining({ code: "authentication" }));

    // Real BroadScopeAspnGateway PascalCase string "Success": "true" + HttpStatus: 200 + RequestId
    expect(
      unwrapQianwenMonitorEnvelope({
        Success: "true",
        HttpStatus: 200,
        RequestId: "req-123",
        DataV2: {
          ret: ["SUCCESS::调用成功"],
          data: {
            success: true,
            data: { originData: [] },
          },
        },
      }),
    ).toEqual({ kind: "inline", data: [] });

    // Real PascalCase "Success": "false" with ErrorCode (auth vs upstream) and HttpStatus 401/403/500
    expect(() =>
      unwrapQianwenMonitorEnvelope({
        Success: "false",
        HttpStatus: 401,
        ErrorCode: "BailianGateway.Login.NotLogined",
      }),
    ).toThrow(expect.objectContaining({ code: "authentication" }));

    expect(() =>
      unwrapQianwenMonitorEnvelope({
        Success: "false",
        HttpStatus: 500,
        ErrorCode: "InternalError",
      }),
    ).toThrow(expect.objectContaining({ code: "upstream", retryable: true }));

    expect(() =>
      unwrapQianwenMonitorEnvelope({
        Success: "true",
        HttpStatus: 403,
        DataV2: { ret: ["SUCCESS::"], data: { success: true, data: { originData: [] } } },
      }),
    ).toThrow(expect.objectContaining({ code: "authentication" }));

    expect(() =>
      unwrapQianwenMonitorEnvelope({
        Success: "true",
        HttpStatus: 502,
        DataV2: { ret: ["SUCCESS::"], data: { success: true, data: { originData: [] } } },
      }),
    ).toThrow(expect.objectContaining({ code: "upstream", retryable: true }));

    // Non-auth ret error does not leak message detail after ::
    let retErr: unknown;
    try {
      unwrapQianwenMonitorEnvelope(
        monitorEnvelope({}, { ret: ["RATE_LIMIT::raw-secret-message"] }).data,
      );
    } catch (err) {
      retErr = err;
    }
    expect(retErr).toMatchObject({ code: "upstream", retryable: true });
    expect(String((retErr as Error).message)).not.toContain("raw-secret-message");

    // Business success false
    expect(() =>
      unwrapQianwenMonitorEnvelope(
        monitorEnvelope({}, { businessSuccess: false, businessCode: "INTERNAL" }).data,
      ),
    ).toThrow(expect.objectContaining({ code: "upstream" }));

    // Conflict: non-empty originData AND dataDownloadUrl
    expect(() =>
      unwrapQianwenMonitorEnvelope(
        monitorEnvelope({
          originData: [{ metricName: "model_usage" }],
          dataDownloadUrl: "https://telemetry.oss-cn-beijing.aliyuncs.com/r.json",
        }).data,
      ),
    ).toThrow(expect.objectContaining({ code: "upstream" }));

    // Missing both
    expect(() => unwrapQianwenMonitorEnvelope(monitorEnvelope({}).data)).toThrow(
      expect.objectContaining({ code: "upstream" }),
    );

    // Malformed types
    expect(() =>
      unwrapQianwenMonitorEnvelope(monitorEnvelope({ originData: "not-array" }).data),
    ).toThrow(expect.objectContaining({ code: "upstream" }));
    expect(() =>
      unwrapQianwenMonitorEnvelope(monitorEnvelope({ dataDownloadUrl: 123 }).data),
    ).toThrow(expect.objectContaining({ code: "upstream" }));
  });

  it("enforces strict OSS URL allowlist and never leaks signed URLs in errors", () => {
    expect(
      validateQianwenOssUrl(
        "https://bailian-telemetry.oss-cn-beijing.aliyuncs.com/export/1.json?Signature=secret",
      ).hostname,
    ).toBe("bailian-telemetry.oss-cn-beijing.aliyuncs.com");
    expect(
      validateQianwenOssUrl(
        "https://bailian-telemetry.oss-cn-beijing.aliyuncs.com:443/export/1.json",
      ).port,
    ).toBe("");
    expect(
      validateQianwenOssUrl("https://oss-cn-hangzhou.aliyuncs.com/bucket/file.json")
        .hostname,
    ).toBe("oss-cn-hangzhou.aliyuncs.com");

    const rejectedUrls = [
      "http://bucket.oss-cn-beijing.aliyuncs.com/a.json?sig=LEAK_TOKEN",
      "https://bucket.oss-cn-beijing.aliyuncs.com:8443/a.json?sig=LEAK_TOKEN",
      "https://user:pass@bucket.oss-cn-beijing.aliyuncs.com/a.json?sig=LEAK_TOKEN",
      "https://@bucket.oss-cn-beijing.aliyuncs.com/a.json?sig=LEAK_TOKEN",
      "https://evil.example.com/a.json?sig=LEAK_TOKEN",
      "https://evil.aliyuncs.com/a.json?sig=LEAK_TOKEN",
      "https://bucket.oss-cn-beijing.aliyuncs.com.evil.com/a.json?sig=LEAK_TOKEN",
      "https://bucket.oss-cn-beijing-internal.aliyuncs.com/a.json?sig=LEAK_TOKEN",
      "https://127.0.0.1/a.json?sig=LEAK_TOKEN",
      "https://localhost/a.json?sig=LEAK_TOKEN",
      "https://169.254.169.254/latest/meta-data?sig=LEAK_TOKEN",
      "https://[::1]/a.json?sig=LEAK_TOKEN",
      "https://a.b.oss-cn-beijing.aliyuncs.com/a.json?sig=LEAK_TOKEN",
    ];

    for (const badUrl of rejectedUrls) {
      let caught: unknown;
      try {
        validateQianwenOssUrl(badUrl);
      } catch (err) {
        caught = err;
      }
      expect(caught, `should reject ${badUrl}`).toMatchObject({ code: "upstream" });
      expect(String((caught as Error).message)).not.toContain("LEAK_TOKEN");
      expect(String((caught as Error).message)).not.toContain(badUrl);
    }
  });

  it("downloads OSS JSON without auth/cookie/client headers, rejects redirects/oversize, and maps 403/404 to retryable upstream", async () => {
    const signedUrl =
      "https://bailian-telemetry.oss-cn-beijing.aliyuncs.com/data/report.json?OSSAccessKeyId=AK_SECRET&Signature=SIG_SECRET";
    const sample = [
      makeSeries("input_tokens", "tokens", 86_400, [
        { timestamp: Date.parse("2026-12-26T16:00:00.000Z"), value: 100 },
      ]),
    ];

    const okHttp = createRecorder(() => Response.json(sample));
    const downloaded = await downloadQianwenMonitorOssJson(signedUrl, okHttp.fetch);
    expect(downloaded).toEqual(sample);
    expect(okHttp.calls).toHaveLength(1);
    const req = okHttp.calls[0]!;
    expect(req.method).toBe("GET");
    expect(req.redirect).toBe("error");
    expect(req.credentials).toBe("omit");
    expect(req.body).toBe("");
    expect(req.headers.get("authorization")).toBeNull();
    expect(req.headers.get("cookie")).toBeNull();
    expect(req.headers.get("user-agent")).toBeNull();

    // OSS 403 and 404 MUST be retryable upstream (NEVER authentication) and leak no signed URL
    for (const status of [403, 404]) {
      const http = createRecorder(
        () => new Response(`AccessDenied for ${signedUrl}`, { status }),
      );
      const err = await downloadQianwenMonitorOssJson(signedUrl, http.fetch).catch(
        (e: unknown) => e,
      );
      expect(err).toMatchObject({ code: "upstream", retryable: true });
      expect((err as { code: string }).code).not.toBe("authentication");
      expect(String((err as Error).message)).not.toContain("SIG_SECRET");
      expect(String((err as Error).message)).not.toContain("AK_SECRET");
    }

    // Redirect rejected
    const redirectHttp = createRecorder(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.example/" },
        }),
    );
    await expect(
      downloadQianwenMonitorOssJson(signedUrl, redirectHttp.fetch),
    ).rejects.toMatchObject({ code: "upstream", retryable: false });

    // Streaming 16 MiB cap aborts immediately when exceeded
    let chunksPulled = 0;
    const oversizedHttp = createRecorder(() => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksPulled += 1;
          controller.enqueue(new Uint8Array(64 * 1024));
        },
      });
      return new Response(stream, { status: 200 });
    });
    const maxBytes = 128 * 1024;
    await expect(
      downloadQianwenMonitorOssJson(signedUrl, oversizedHttp.fetch, { maxBytes }),
    ).rejects.toMatchObject({ code: "upstream", retryable: false });
    expect(chunksPulled).toBeLessThanOrEqual(4);
    expect(QIANWEN_ANALYTICS_MAX_BYTES).toBe(16 * 1024 * 1024);
  });

  it("shares the timeout budget across Flat API and OSS download and maps OSS timeout to retryable upstream", async () => {
    vi.useFakeTimers();
    const signedUrl =
      "https://bailian-telemetry.oss-cn-beijing.aliyuncs.com/data/slow.json?Signature=SECRET";
    const http = createRecorder((call, signal) => {
      if (call.url.toString() === QIANWEN_FLAT_API_URL) {
        return new Promise<Response>(resolve => {
          setTimeout(
            () => resolve(Response.json(monitorEnvelope({ dataDownloadUrl: signedUrl }))),
            20_000,
          );
        });
      }
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    });

    const pending = fetchQianwenMonitorSeries(
      {
        startTimeMs: Date.parse("2026-12-25T16:00:00.000Z"),
        endTimeMs: Date.parse("2026-12-26T16:00:00.000Z"),
        stepSec: 3_600,
        accessToken: "mgmt-token",
      },
      http.fetch,
      PRESENTATION,
      { timeoutMs: 35_000 },
    );
    const settled = pending.catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(http.calls).toHaveLength(2);
    // Remaining budget is 15_000ms (total 35_000ms)
    await vi.advanceTimersByTimeAsync(15_000);
    const err = await settled;
    expect(err).toMatchObject({ code: "upstream", retryable: true });
    expect(String((err as Error).message)).not.toContain("SECRET");
  });

  it("produces identical AnalyticsData from inline originData and OSS dataDownloadUrl", async () => {
    const nowMs = Date.parse("2026-12-26T04:00:00.000Z"); // 2026-12-26 12:00 +08:00
    const { startMs, endMs } = resolveQianwenWindowRange("last-7-days", nowMs);
    const day0End = startMs + DAY_MS;
    const rawSeries = [
      makeSeries("input_tokens", "tokens", 86_400, [
        { timestamp: day0End, value: 1_000 },
      ]),
      makeSeries("cached_tokens", "tokens", 86_400, [{ timestamp: day0End, value: 250 }]),
      makeSeries("output_tokens", "tokens", 86_400, [{ timestamp: day0End, value: 500 }]),
      makeSeries("total_tokens", "tokens", 86_400, [
        { timestamp: day0End, value: 1_500 },
      ]),
      makeSeries("web_search_count", "count", 86_400, [{ timestamp: day0End, value: 3 }]),
    ];

    const inlineHttp = createRecorder(() =>
      Response.json(monitorEnvelope({ originData: rawSeries })),
    );
    const ossUrl =
      "https://telemetry.oss-cn-beijing.aliyuncs.com/qwen/out.json?Signature=s";
    const ossHttp = createRecorder(call =>
      call.url.toString() === QIANWEN_FLAT_API_URL
        ? Response.json(monitorEnvelope({ dataDownloadUrl: ossUrl }))
        : Response.json(rawSeries),
    );

    const inlineRaw = await fetchQianwenMonitorSeries(
      { startTimeMs: startMs, endTimeMs: endMs, stepSec: 86_400, accessToken: "t" },
      inlineHttp.fetch,
      PRESENTATION,
    );
    const ossRaw = await fetchQianwenMonitorSeries(
      { startTimeMs: startMs, endTimeMs: endMs, stepSec: 86_400, accessToken: "t" },
      ossHttp.fetch,
      PRESENTATION,
    );

    const fromInline = mapQianwenMonitorData(inlineRaw, {
      windowId: "last-7-days",
      startMs,
      endMs,
      nowMs,
    });
    const fromOss = mapQianwenMonitorData(ossRaw, {
      windowId: "last-7-days",
      startMs,
      endMs,
      nowMs,
    });

    expect(fromInline).toEqual(fromOss);
    expect(validateAnalyticsData(fromInline)).toEqual([]);
  });

  it("loads PERSONAL and BOTH models from qianwenCatalog while excluding TEAM-only models and falling back gracefully", async () => {
    const catalogEnvelope = (list: unknown[], pageNo = 1, total = list.length) => ({
      code: "200",
      successResponse: true,
      data: {
        success: true,
        errorCode: "",
        DataV2: {
          ret: ["SUCCESS::"],
          data: {
            code: "200",
            success: true,
            data: { pageNo, pageSize: 100, total, list },
          },
        },
      },
    });

    const http = createRecorder(call => {
      expect(`${call.url.origin}${call.url.pathname}`).toBe(CATALOG_URL);
      const form = new URLSearchParams(call.body);
      const params = JSON.parse(form.get("params") ?? "{}") as {
        Data: { input: { edition: string } };
      };
      if (params.Data.input.edition === "PERSONAL") {
        return Response.json(
          catalogEnvelope([
            {
              modelId: "qwen3-personal-only",
              name: JSON.stringify({ "zh-CN": "千问个人专属", "en-US": "Qwen Personal" }),
              capabilities: [],
            },
            {
              modelId: "qwen3-max",
              name: JSON.stringify({ "zh-CN": "通义千问 Max" }),
              capabilities: [],
            },
          ]),
        );
      }
      return Response.json(
        catalogEnvelope([
          {
            modelId: "qwen3-max",
            name: JSON.stringify({ "zh-CN": "通义千问 Max" }),
            capabilities: [],
          },
          {
            modelId: "qwen3-team-only",
            name: JSON.stringify({ "zh-CN": "团队专属模型" }),
            capabilities: [],
          },
        ]),
      );
    });

    const options = await loadQianwenPersonalModelOptions(http.fetch, {
      userAgent: "astra-conductor",
    });
    expect(options).toEqual([
      { id: "qwen3-personal-only", label: "千问个人专属" },
      { id: "qwen3-max", label: "通义千问 Max" },
    ]);

    // Graceful fallback on failure
    const failingHttp = createRecorder(() => new Response("error", { status: 503 }));
    await expect(loadQianwenPersonalModelOptions(failingHttp.fetch)).resolves.toEqual([]);
  });
});

describe("qianwen analytics mapper", () => {
  it("resolves all 5 Asia/Shanghai windows and aligns cross-midnight day points accurately", () => {
    expect(QIANWEN_ANALYTICS_TIME_ZONE).toBe("Asia/Shanghai");
    expect(QIANWEN_DEFAULT_WINDOW_ID).toBe("last-30-days");
    expect(QIANWEN_ANALYTICS_WINDOWS.map(w => w.id)).toEqual([
      "last-30-days",
      "last-7-days",
      "today-hourly",
      "last-30-days-hourly",
      "today-minute",
    ]);

    // 2026-12-27 00:05:00 +08:00 === 2026-12-26T16:05:00.000Z
    const justAfterMidnight = Date.parse("2026-12-26T16:05:00.000Z");
    const todayStart = Date.parse("2026-12-26T16:00:00.000Z"); // 2026-12-27 00:00 +08:00
    const tomorrowStart = Date.parse("2026-12-27T16:00:00.000Z"); // 2026-12-28 00:00 +08:00
    expect(shanghaiDayStartMs(justAfterMidnight)).toBe(todayStart);

    expect(resolveQianwenWindowRange("last-30-days", justAfterMidnight)).toEqual({
      startMs: todayStart - 29 * DAY_MS,
      endMs: tomorrowStart,
    });
    expect(resolveQianwenWindowRange("last-7-days", justAfterMidnight)).toEqual({
      startMs: todayStart - 6 * DAY_MS,
      endMs: tomorrowStart,
    });
    expect(resolveQianwenWindowRange("today-hourly", justAfterMidnight)).toEqual({
      startMs: todayStart,
      endMs: tomorrowStart,
    });
    expect(resolveQianwenWindowRange("last-30-days-hourly", justAfterMidnight)).toEqual({
      startMs: todayStart - 29 * DAY_MS,
      endMs: tomorrowStart,
    });
    expect(resolveQianwenWindowRange("today-minute", justAfterMidnight)).toEqual({
      startMs: todayStart,
      endMs: tomorrowStart,
    });

    // Cross-midnight point: timestamp = 2026-12-27 00:00 +08:00 belongs to 2026-12-26 (index 5 of 7)
    // and timestamp = 2026-12-28 00:00 +08:00 belongs to 2026-12-27 (index 6, partial).
    const range7 = resolveQianwenWindowRange("last-7-days", justAfterMidnight);
    const yesterdayEnd = todayStart; // 2026-12-27 00:00 +08:00
    const todayEnd = tomorrowStart; // 2026-12-28 00:00 +08:00

    // Points intentionally out-of-order
    const mapped = mapQianwenMonitorData(
      [
        makeSeries("input_tokens", "tokens", 86_400, [
          { timestamp: todayEnd, value: 400 },
          { timestamp: yesterdayEnd, value: 1_000 },
        ]),
        makeSeries("cached_tokens", "tokens", 86_400, [
          { timestamp: todayEnd, value: 100 },
          { timestamp: yesterdayEnd, value: 600 },
        ]),
        makeSeries("output_tokens", "tokens", 86_400, [
          { timestamp: todayEnd, value: 200 },
          { timestamp: yesterdayEnd, value: 500 },
        ]),
        makeSeries("total_tokens", "tokens", 86_400, [
          { timestamp: todayEnd, value: 600 },
          { timestamp: yesterdayEnd, value: 1_500 },
        ]),
      ],
      { windowId: "last-7-days", ...range7, nowMs: justAfterMidnight },
    );

    expect(validateAnalyticsData(mapped)).toEqual([]);
    const axis = mapped.axes[0]!;
    expect(axis.buckets).toHaveLength(7);
    expect(axis.buckets[5]).toEqual({
      startMs: todayStart - DAY_MS,
      endMs: todayStart,
      state: "closed",
    });
    expect(axis.buckets[6]).toEqual({
      startMs: todayStart,
      endMs: tomorrowStart,
      state: "partial",
    });

    const tokensPanel = mapped.sections[0]!.panels[0]!;
    expect(tokensPanel.kind).toBe("time-breakdown");
    if (tokensPanel.kind !== "time-breakdown") throw new Error("expected time-breakdown");
    expect(tokensPanel.series.map(s => s.id)).toEqual([
      "uncached-input",
      "cached-input",
      "output",
    ]);
    // Yesterday (index 5): uncached = 400, cached = 600, output = 500
    expect(tokensPanel.series[0]!.values[5]).toBe(400);
    expect(tokensPanel.series[1]!.values[5]).toBe(600);
    expect(tokensPanel.series[2]!.values[5]).toBe(500);
    // Today (index 6): uncached = 300, cached = 100, output = 200
    expect(tokensPanel.series[0]!.values[6]).toBe(300);
    expect(tokensPanel.series[1]!.values[6]).toBe(100);
    expect(tokensPanel.series[2]!.values[6]).toBe(200);

    // Cache hit rate: bucket 5 = 60%, bucket 6 = 25%, weighted summary = (600+100)/(1000+400)*100 = 50%
    const cacheAnnotation = tokensPanel.annotations?.[0]!;
    expect(cacheAnnotation.id).toBe("cache-hit-rate");
    expect(cacheAnnotation.values[5]).toBeCloseTo(60, 6);
    expect(cacheAnnotation.values[6]).toBeCloseTo(25, 6);
    expect(cacheAnnotation.summaryValue).toBeCloseTo(50, 6);

    // No tool series returned -> tools panel is empty/not-reported
    expect(mapped.sections[0]!.panels[1]).toEqual({
      id: "tools",
      label: "工具用量",
      kind: "empty",
      unit: { id: "count", kind: "count", label: "次", fractionDigits: 0 },
      reason: "not-reported",
    });
  });

  it("truncates future buckets for today-hourly and today-minute windows", () => {
    // 2026-12-26 02:03:30 +08:00 === 2026-12-25T18:03:30.000Z
    const nowMs = Date.parse("2026-12-25T18:03:30.000Z");
    const hourlyRange = resolveQianwenWindowRange("today-hourly", nowMs);
    const hourly = mapQianwenMonitorData(
      [
        makeSeries("input_tokens", "tokens", 3_600, [
          { timestamp: hourlyRange.startMs + HOUR_MS, value: 10 },
          // Future bucket within [startMs, endMs) must be truncated
          { timestamp: hourlyRange.startMs + 5 * HOUR_MS, value: 0 },
        ]),
        makeSeries("output_tokens", "tokens", 3_600, [
          { timestamp: hourlyRange.startMs + HOUR_MS, value: 5 },
        ]),
        makeSeries("total_tokens", "tokens", 3_600, [
          { timestamp: hourlyRange.startMs + HOUR_MS, value: 15 },
        ]),
      ],
      { windowId: "today-hourly", ...hourlyRange, nowMs },
    );
    expect(validateAnalyticsData(hourly)).toEqual([]);
    // 00:00-01:00 (closed), 01:00-02:00 (closed), 02:00-03:00 (partial)
    expect(hourly.axes[0]!.buckets).toHaveLength(3);
    expect(hourly.axes[0]!.buckets.map(b => b.state)).toEqual([
      "closed",
      "closed",
      "partial",
    ]);

    const minuteRange = resolveQianwenWindowRange("today-minute", nowMs);
    const minute = mapQianwenMonitorData(
      [
        makeSeries("input_tokens", "tokens", 60, [
          { timestamp: minuteRange.startMs + MINUTE_MS, value: 20 },
        ]),
        makeSeries("output_tokens", "tokens", 60, [
          { timestamp: minuteRange.startMs + MINUTE_MS, value: 10 },
        ]),
        makeSeries("total_tokens", "tokens", 60, [
          { timestamp: minuteRange.startMs + MINUTE_MS, value: 30 },
        ]),
      ],
      { windowId: "today-minute", ...minuteRange, nowMs },
    );
    expect(validateAnalyticsData(minute)).toEqual([]);
    // 2 hours + 3 full minutes + current minute = 124 buckets
    expect(minute.axes[0]!.buckets).toHaveLength(124);
    expect(minute.axes[0]!.buckets.at(-1)?.state).toBe("partial");
  });

  it("applies Qwen sparse omission rules for cached_tokens and tools while preserving mid-series gaps as null", () => {
    const nowMs = Date.parse("2026-12-26T04:00:00.000Z"); // 2026-12-26 12:00 +08:00
    const range = resolveQianwenWindowRange("last-7-days", nowMs);
    const b0 = range.startMs + DAY_MS;
    const b2 = range.startMs + 3 * DAY_MS;

    // cached_tokens omitted entirely, input/output/total present on b0 & b2 (gap on b1)
    // Only web_search_count returned (with gap on b1); other 4 tool series omitted -> zero-filled on b0 & b2 only
    const mapped = mapQianwenMonitorData(
      [
        makeSeries("input_tokens", "tokens", 86_400, [
          { timestamp: b0, value: 100 },
          { timestamp: b2, value: 0 },
        ]),
        makeSeries("output_tokens", "tokens", 86_400, [
          { timestamp: b0, value: 50 },
          { timestamp: b2, value: 0 },
        ]),
        makeSeries("total_tokens", "tokens", 86_400, [
          { timestamp: b0, value: 150 },
          { timestamp: b2, value: 0 },
        ]),
        makeSeries("web_search_count", "count", 86_400, [
          { timestamp: b0, value: 4 },
          { timestamp: b2, value: 2 },
        ]),
      ],
      { windowId: "last-7-days", ...range, nowMs },
    );

    expect(validateAnalyticsData(mapped)).toEqual([]);
    const tokens = mapped.sections[0]!.panels[0]!;
    if (tokens.kind !== "time-breakdown") throw new Error("expected time-breakdown");
    // b0: cached=0, uncached=100, output=50; b1: all null (gap); b2: all 0 (confirmed zero)
    expect(tokens.series[0]!.values.slice(0, 3)).toEqual([100, null, 0]);
    expect(tokens.series[1]!.values.slice(0, 3)).toEqual([0, null, 0]);
    expect(tokens.series[2]!.values.slice(0, 3)).toEqual([50, null, 0]);
    // Cache hit rate: b0=0, b1=null, b2=null (input=0 -> null, never NaN)
    expect(tokens.annotations?.[0]!.values.slice(0, 3)).toEqual([0, null, null]);
    expect(tokens.annotations?.[0]!.summaryValue).toBe(0);

    const tools = mapped.sections[0]!.panels[1]!;
    if (tools.kind !== "time-breakdown") throw new Error("expected time-breakdown");
    expect(tools.series.map(s => s.id)).toEqual([
      "code-interpreter",
      "i2i-search",
      "t2i-search",
      "web-extractor",
      "web-search",
    ]);
    // web-search: [4, null, 2, null...]
    expect(tools.series[4]!.values.slice(0, 4)).toEqual([4, null, 2, null]);
    // Omitted tool series: zero-filled ONLY on observed tool buckets (b0, b2), null on b1/b3
    expect(tools.series[0]!.values.slice(0, 4)).toEqual([0, null, 0, null]);
    expect(tools.series[1]!.values.slice(0, 4)).toEqual([0, null, 0, null]);
  });

  it("isolates ONLY the tokens panel to unavailable on token math contradictions while keeping tools intact", () => {
    const nowMs = Date.parse("2026-12-26T04:00:00.000Z");
    const range = resolveQianwenWindowRange("last-7-days", nowMs);
    const b0 = range.startMs + DAY_MS;

    // cached_tokens > input_tokens
    const cachedExceedsInput = mapQianwenMonitorData(
      [
        makeSeries("input_tokens", "tokens", 86_400, [{ timestamp: b0, value: 100 }]),
        makeSeries("cached_tokens", "tokens", 86_400, [{ timestamp: b0, value: 120 }]),
        makeSeries("output_tokens", "tokens", 86_400, [{ timestamp: b0, value: 50 }]),
        makeSeries("total_tokens", "tokens", 86_400, [{ timestamp: b0, value: 150 }]),
        makeSeries("code_interpreter_count", "count", 86_400, [
          { timestamp: b0, value: 5 },
        ]),
      ],
      { windowId: "last-7-days", ...range, nowMs },
    );
    expect(validateAnalyticsData(cachedExceedsInput)).toEqual([]);
    expect(cachedExceedsInput.sections[0]!.panels[0]).toMatchObject({
      id: "tokens",
      kind: "unavailable",
    });
    expect(cachedExceedsInput.sections[0]!.panels[1]).toMatchObject({
      id: "tools",
      kind: "time-breakdown",
    });

    // input + output !== total
    const sumMismatch = mapQianwenMonitorData(
      [
        makeSeries("input_tokens", "tokens", 86_400, [{ timestamp: b0, value: 100 }]),
        makeSeries("cached_tokens", "tokens", 86_400, [{ timestamp: b0, value: 20 }]),
        makeSeries("output_tokens", "tokens", 86_400, [{ timestamp: b0, value: 50 }]),
        makeSeries("total_tokens", "tokens", 86_400, [{ timestamp: b0, value: 999 }]),
        makeSeries("web_search_count", "count", 86_400, [{ timestamp: b0, value: 2 }]),
      ],
      { windowId: "last-7-days", ...range, nowMs },
    );
    expect(validateAnalyticsData(sumMismatch)).toEqual([]);
    expect(sumMismatch.sections[0]!.panels[0]).toMatchObject({
      id: "tokens",
      kind: "unavailable",
    });
    expect(sumMismatch.sections[0]!.panels[1]).toMatchObject({
      id: "tools",
      kind: "time-breakdown",
    });
  });

  it("rejects duplicate bucket points, duplicate metric series, unaligned timestamps, out-of-range timestamps, and invalid values", () => {
    const nowMs = Date.parse("2026-12-26T04:00:00.000Z");
    const range = resolveQianwenWindowRange("last-7-days", nowMs);
    const b0 = range.startMs + DAY_MS;

    // Duplicate bucket point
    expect(() =>
      mapQianwenMonitorData(
        [
          makeSeries("input_tokens", "tokens", 86_400, [
            { timestamp: b0, value: 10 },
            { timestamp: b0, value: 20 },
          ]),
        ],
        { windowId: "last-7-days", ...range, nowMs },
      ),
    ).toThrow(expect.objectContaining({ code: "upstream" }));

    // Duplicate metric series (e.g. extra label collision)
    expect(() =>
      mapQianwenMonitorData(
        [
          makeSeries("input_tokens", "tokens", 86_400, [{ timestamp: b0, value: 10 }]),
          makeSeries("input_tokens", "tokens", 86_400, [{ timestamp: b0, value: 20 }]),
        ],
        { windowId: "last-7-days", ...range, nowMs },
      ),
    ).toThrow(expect.objectContaining({ code: "upstream" }));

    // Unaligned timestamp
    expect(() =>
      mapQianwenMonitorData(
        [
          makeSeries("input_tokens", "tokens", 86_400, [
            { timestamp: b0 + 1_000, value: 10 },
          ]),
        ],
        { windowId: "last-7-days", ...range, nowMs },
      ),
    ).toThrow(expect.objectContaining({ code: "upstream" }));

    // Out-of-range timestamp (before startMs)
    expect(() =>
      mapQianwenMonitorData(
        [
          makeSeries("input_tokens", "tokens", 86_400, [
            { timestamp: range.startMs, value: 10 },
          ]),
        ],
        { windowId: "last-7-days", ...range, nowMs },
      ),
    ).toThrow(expect.objectContaining({ code: "upstream" }));

    // Negative / non-integer value
    expect(() =>
      mapQianwenMonitorData(
        [makeSeries("input_tokens", "tokens", 86_400, [{ timestamp: b0, value: -1 }])],
        { windowId: "last-7-days", ...range, nowMs },
      ),
    ).toThrow(expect.objectContaining({ code: "upstream" }));

    // Inline empty array -> valid empty panels with no axes
    const empty = mapQianwenMonitorData([], {
      windowId: "last-7-days",
      ...range,
      nowMs,
    });
    expect(validateAnalyticsData(empty)).toEqual([]);
    expect(empty.axes).toEqual([]);
    expect(empty.sections[0]!.panels).toEqual([
      {
        id: "tokens",
        label: "模型用量",
        kind: "empty",
        unit: { id: "tokens", kind: "tokens", label: "Tokens", fractionDigits: 0 },
        reason: "no-data",
      },
      {
        id: "tools",
        label: "工具用量",
        kind: "empty",
        unit: { id: "count", kind: "count", label: "次", fractionDigits: 0 },
        reason: "not-reported",
      },
    ]);
  });
});

class PlaintextCipher implements CredentialCipherPort {
  async isAvailable(): Promise<boolean> {
    return true;
  }
  async encrypt(plaintext: string): Promise<Uint8Array> {
    return Buffer.from(plaintext, "utf8");
  }
  async decrypt(
    ciphertext: Uint8Array,
  ): Promise<{ plaintext: string; shouldReEncrypt: boolean }> {
    return {
      plaintext: Buffer.from(ciphertext).toString("utf8"),
      shouldReEncrypt: false,
    };
  }
}

describe("Alibaba UsageAnalyticsCapability and RefreshCoordinator integration", () => {
  const now = new Date("2026-12-26T04:00:00.000Z"); // 2026-12-26 12:00 +08:00

  function makeAccount(overrides: Partial<Account> = {}): Account {
    return {
      id: "qwen-acc-1",
      provider: "alibaba",
      offeringId: "aliyun-token-plan-subscription",
      authMethod: "device-code",
      stableIdentity: "aliyun-token-plan:1234567890",
      displayName: "百炼 / 千问 Token Plan",
      maskedIdentifier: "12***90",
      enabled: true,
      credentialState: "available",
      publicMetadata: { deviceId: "dev-1" },
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      ...overrides,
    };
  }

  function makeSnapshot(plan: string): UsageSnapshot {
    return {
      accountId: "qwen-acc-1",
      plan,
      overallRemainingPercentage: null,
      groups: [{ key: "default", displayName: null, quotas: [] }],
      extras: [],
      extraCredits: null,
      resetCredits: null,
      fetchedAt: now.toISOString(),
    };
  }

  function makeEnvelope(
    account: Account,
    expiresAt: string | null = new Date(now.getTime() + 3_600_000).toISOString(),
  ): CredentialEnvelope {
    return {
      version: 1,
      accountId: account.id,
      provider: account.provider,
      authMethod: account.authMethod,
      expiresAt,
      secrets: { accessToken: "mgmt-secret-token" },
    };
  }

  it("registers analytics, expiryWarningLeadMs (4h), and supportsTargetedReauthorize on Alibaba bundle", () => {
    const http = createRecorder(() => Response.json(monitorEnvelope({ originData: [] })));
    const storage = new MemoryStorage();
    const vault = new CredentialVault(storage, new PlaintextCipher());
    const services = httpServices(http.fetch, { now: () => now })
      .value(CoreServices.storage, storage)
      .value(CoreServices.vault, vault);
    const contribution = createAlibabaProvider(services);
    const registry = new ProviderRegistry([contribution]);

    expect(registry.getAccount("alibaba")?.expiryWarningLeadMs).toBe(14_400_000);
    expect(ALIBABA_EXPIRY_WARNING_LEAD_MS).toBe(14_400_000);
    expect(registry.getAccount("alibaba")?.supportsTargetedReauthorize).toBe(true);
    expect(registry.getUsage("alibaba")?.analytics).toBeDefined();
  });

  it("describe() gates strictly on subscription device-code account with non-empty snapshot.plan", () => {
    const http = createRecorder(() => Response.json(monitorEnvelope({ originData: [] })));
    const storage = new MemoryStorage();
    const vault = new CredentialVault(storage, new PlaintextCipher());
    const services = httpServices(http.fetch, { now: () => now })
      .value(CoreServices.storage, storage)
      .value(CoreServices.vault, vault);
    const analytics = createAlibabaProvider(services).usage!.analytics!;

    const subAccount = makeAccount();
    const apiKeyAccount = makeAccount({
      offeringId: "aliyun-token-plan",
      authMethod: "api-key",
    });

    expect(analytics.describe(apiKeyAccount, makeSnapshot("pro"))).toBeNull();
    expect(analytics.describe(subAccount, null)).toBeNull();
    expect(analytics.describe(subAccount, makeSnapshot(""))).toBeNull();
    expect(analytics.describe(subAccount, makeSnapshot("   "))).toBeNull();

    // Active personal plan (including unknown tier and empty quotas) gets full valid definition
    const def = analytics.describe(subAccount, makeSnapshot("ultra"));
    expect(def).not.toBeNull();
    validateAnalyticsDefinition(def!);
    expect(def!.timeZone).toBe("Asia/Shanghai");
    expect(def!.defaultWindowId).toBe("last-30-days");
    expect(def!.windows.map(w => ({ id: w.id, dims: w.dimensionIds }))).toEqual([
      { id: "last-30-days", dims: ["model"] },
      { id: "last-7-days", dims: ["model"] },
      { id: "today-hourly", dims: [] },
      { id: "last-30-days-hourly", dims: [] },
      { id: "today-minute", dims: [] },
    ]);
    expect(def!.dimensions).toHaveLength(1);
    expect(def!.dimensions[0]!.id).toBe("model");
    expect(def!.dimensions[0]!.allowAll).toBe(true);
  });

  it("rejects expired tokens without network calls, honors clientIdentity, and leaves UsageSnapshot untouched via RefreshCoordinator", async () => {
    const range = resolveQianwenWindowRange("last-7-days", now.getTime());
    const b0 = range.startMs + DAY_MS;
    const sample = [
      makeSeries("input_tokens", "tokens", 86_400, [{ timestamp: b0, value: 800 }]),
      makeSeries("cached_tokens", "tokens", 86_400, [{ timestamp: b0, value: 200 }]),
      makeSeries("output_tokens", "tokens", 86_400, [{ timestamp: b0, value: 400 }]),
      makeSeries("total_tokens", "tokens", 86_400, [{ timestamp: b0, value: 1_200 }]),
    ];
    const http = createRecorder(() =>
      Response.json(monitorEnvelope({ originData: sample })),
    );
    const storage = new MemoryStorage();
    const vault = new CredentialVault(storage, new PlaintextCipher());
    const services = httpServices(http.fetch, { now: () => now })
      .value(CoreServices.storage, storage)
      .value(CoreServices.vault, vault);
    const contribution = createAlibabaProvider(services);
    const registry = new ProviderRegistry([contribution]);
    const analytics = contribution.usage!.analytics!;

    const acc = makeAccount();
    // Expired token -> authentication error with ZERO outbound HTTP requests
    await expect(
      analytics.query(
        acc,
        makeEnvelope(acc, new Date(now.getTime() - 1).toISOString()),
        {
          window: { windowId: "last-7-days", grain: "day", ...range },
          timeZone: "Asia/Shanghai",
          filters: [],
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "authentication" });
    expect(http.calls).toHaveLength(0);

    // Model filter rejected on hourly window
    const hourlyRange = resolveQianwenWindowRange("today-hourly", now.getTime());
    await expect(
      analytics.query(
        acc,
        makeEnvelope(acc),
        {
          window: { windowId: "today-hourly", grain: "hour", ...hourlyRange },
          timeZone: "Asia/Shanghai",
          filters: [{ dimensionId: "model", optionId: "qwen3-max" }],
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "validation" });
    expect(http.calls).toHaveLength(0);

    // End-to-end through RefreshCoordinator.queryUsageAnalytics: validates & does not modify UsageSnapshot
    const compatAccount = makeAccount({
      publicMetadata: { deviceId: "dev-1", clientIdentity: QIANWEN_CLI_IDENTITY },
    });
    await vault.saveAccount(compatAccount, makeEnvelope(compatAccount));
    const originalSnapshot = makeSnapshot("pro");
    storage.snapshots.save(originalSnapshot);

    const coordinator = new RefreshCoordinator(storage, vault, registry);
    const result = await coordinator.queryUsageAnalytics({
      accountId: compatAccount.id,
      queryKey: "ctx-1|qwen-acc-1|last-7-days|qwen3-max",
      query: {
        window: { windowId: "last-7-days", grain: "day", ...range },
        timeZone: "Asia/Shanghai",
        filters: [{ dimensionId: "model", optionId: "qwen3-max" }],
      },
      signal: new AbortController().signal,
    });

    expect(validateAnalyticsData(result)).toEqual([]);
    expect(http.calls).toHaveLength(1);
    expect(http.calls[0]!.headers.get("user-agent")).toBe(QIANWEN_CLI_USER_AGENT);
    expect(storage.snapshots.get(compatAccount.id)).toEqual(originalSnapshot);

    // Default identity sends ALIBABA_CLIENT_USER_AGENT
    await analytics.query(
      acc,
      makeEnvelope(acc),
      {
        window: { windowId: "last-7-days", grain: "day", ...range },
        timeZone: "Asia/Shanghai",
        filters: [],
      },
      new AbortController().signal,
    );
    expect(http.calls[1]!.headers.get("user-agent")).toBe(ALIBABA_CLIENT_USER_AGENT);
  });
});
