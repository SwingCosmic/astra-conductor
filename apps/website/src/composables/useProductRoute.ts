import { onMounted, onUnmounted, ref, watch } from "vue";

export type ProductId = "polyquota" | "graph-agent";

function parseHashToProduct(hash: string): ProductId {
  const normalized = hash.replace(/^#\/?/, "").trim().toLowerCase();
  if (normalized === "graph-agent" || normalized.startsWith("graph-agent/")) {
    return "graph-agent";
  }
  return "polyquota";
}

export function useProductRoute() {
  const initial: ProductId =
    typeof window !== "undefined"
      ? parseHashToProduct(window.location.hash)
      : "polyquota";
  const activeProduct = ref<ProductId>(initial);

  function syncDocumentProduct(product: ProductId): void {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-product", product);
      const iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (iconLink) {
        iconLink.href =
          product === "graph-agent" ? "./icons/graphagent.svg" : "./icons/polyquota.svg";
      }
    }
  }

  function handleHashChange(): void {
    if (typeof window === "undefined") {
      return;
    }
    const hash = window.location.hash;
    // Preserve product route if user clicked an in-page section anchor (#features, #architecture, etc.)
    if (hash.startsWith("#/")) {
      const next = parseHashToProduct(hash);
      if (next !== activeProduct.value) {
        activeProduct.value = next;
      }
    }
  }

  function selectProduct(product: ProductId): void {
    const changed = activeProduct.value !== product;
    activeProduct.value = product;
    if (typeof window !== "undefined") {
      const targetHash = `#/${product}`;
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, "", targetHash);
      }
      if (changed) {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    }
  }

  watch(activeProduct, syncDocumentProduct, { immediate: true });

  onMounted(() => {
    if (typeof window !== "undefined") {
      if (!window.location.hash || window.location.hash === "#") {
        window.history.replaceState(null, "", `#/${activeProduct.value}`);
      }
      window.addEventListener("hashchange", handleHashChange);
    }
  });

  onUnmounted(() => {
    if (typeof window !== "undefined") {
      window.removeEventListener("hashchange", handleHashChange);
    }
  });

  return {
    activeProduct,
    selectProduct,
  };
}
