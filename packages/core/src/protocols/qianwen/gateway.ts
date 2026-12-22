/** 千问 CLI 1.15.0 控制台网关。这里只组装业务表单，鉴权由调用方分别处理。 */
export const QIANWEN_GATEWAY_ROOT = "https://cs-data.qianwenai.com";
export const QIANWEN_GATEWAY_PATH = "cli/api.json";

export function qianwenGatewayTarget(
  api: string,
  data?: Readonly<Record<string, unknown>>,
) {
  const cornerstoneParam = {
    protocol: "V2",
    console: "ONE_CONSOLE",
    productCode: "p_efm",
    switchUserType: 3,
    consoleSite: "QIANWENAI",
  };
  return {
    relativePath: QIANWEN_GATEWAY_PATH,
    query: { action: "BroadScopeAspnGateway", product: "sfm_bailian", api },
    form: new URLSearchParams({
      params: JSON.stringify({ Api: api, V: "1.0", Data: { ...data, cornerstoneParam } }),
      region: "cn-beijing",
    }),
  };
}
