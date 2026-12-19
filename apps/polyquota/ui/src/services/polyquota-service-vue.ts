import { inject, type InjectionKey } from "vue";
import type { IPolyQuotaService } from "./polyquota-service";

export const polyQuotaServiceKey: InjectionKey<IPolyQuotaService> =
  Symbol("polyQuotaService");

export function usePolyQuotaService(): IPolyQuotaService {
  const service = inject(polyQuotaServiceKey);
  if (!service) throw new Error("PolyQuota service was not provided");
  return service;
}

/** 可选注入：卡片组件在无宿主环境（如孤立单测挂载）下仍要能渲染。 */
export function findPolyQuotaService(): IPolyQuotaService | null {
  return inject(polyQuotaServiceKey) ?? null;
}
