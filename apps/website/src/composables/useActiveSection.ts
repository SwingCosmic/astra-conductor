import { onMounted, onUnmounted, ref, watch, type Ref } from "vue";

export function useActiveSection(sectionIds: Ref<readonly string[]>) {
  const activeSection = ref<string>(sectionIds.value[0] ?? "");
  let observer: IntersectionObserver | null = null;

  function teardown(): void {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function setup(): void {
    teardown();
    const ids = sectionIds.value;
    activeSection.value = ids[0] ?? "";

    if (
      ids.length === 0 ||
      typeof window === "undefined" ||
      typeof document === "undefined" ||
      typeof window.IntersectionObserver !== "function"
    ) {
      return;
    }

    observer = new window.IntersectionObserver(
      entries => {
        const visible = entries
          .filter(entry => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target.id) {
          activeSection.value = visible[0].target.id;
        }
      },
      {
        rootMargin: "-20% 0px -55% 0px",
        threshold: [0.05, 0.2, 0.5],
      },
    );

    for (const id of ids) {
      const target = document.getElementById(id);
      if (target) {
        observer.observe(target);
      }
    }
  }

  onMounted(() => {
    setup();
  });

  watch(sectionIds, () => {
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(setup);
    }
  });

  onUnmounted(teardown);

  return {
    activeSection,
    refreshSections: setup,
  };
}
