import type { ProductId } from "../content/types";

export function getProductIconSrc(product: ProductId): string {
  return product === "graph-agent" ? "./icons/graphagent.svg" : "./icons/polyquota.svg";
}
