import { parseSafeExternalHref } from "@lovekicher/omnichat";

export { parseSafeExternalHref };

/**
 * 兜底拦截自定义消息段（如工具来源列表等 `.stream-message` 之外区域）中的超链接点击，
 * 禁止当前窗口直接导航导致白屏；`.stream-message` 内部链接由 OmniChat 的
 * `stream.linkPolicy: "safe-external-blank"` 原生处理，此处不再重复打开。
 */
export function handleChatLinkActivation(event: MouseEvent): boolean {
  if (event.defaultPrevented) return false;
  if (event.type === "auxclick" && event.button !== 1) return false;
  const target = event.target instanceof Element ? event.target : null;
  const anchor = target?.closest<HTMLAnchorElement>(".omnichat__messages a");
  if (!anchor || anchor.closest(".stream-message")) return false;

  event.preventDefault();
  const safeHref = parseSafeExternalHref(anchor.getAttribute("href"));
  if (safeHref) {
    window.open(safeHref, "_blank", "noopener,noreferrer");
  }
  return true;
}
