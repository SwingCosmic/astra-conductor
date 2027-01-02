import type { Directive } from "vue";

const observerMap = new WeakMap<HTMLElement, IntersectionObserver>();

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export const vReveal: Directive<HTMLElement, number | undefined> = {
  mounted(el, binding) {
    if (typeof binding.value === "number" && binding.value > 0) {
      el.style.setProperty("--reveal-delay", `${binding.value}ms`);
    }

    if (
      prefersReducedMotion() ||
      typeof window === "undefined" ||
      typeof window.IntersectionObserver !== "function"
    ) {
      el.setAttribute("data-reveal", "visible");
      return;
    }

    el.setAttribute("data-reveal", "pending");

    const observer = new window.IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            el.setAttribute("data-reveal", "visible");
            observer.disconnect();
            observerMap.delete(el);
            break;
          }
        }
      },
      {
        threshold: 0.08,
        rootMargin: "0px 0px -32px 0px",
      },
    );

    observer.observe(el);
    observerMap.set(el, observer);
  },
  unmounted(el) {
    const observer = observerMap.get(el);
    if (observer) {
      observer.disconnect();
      observerMap.delete(el);
    }
  },
};
