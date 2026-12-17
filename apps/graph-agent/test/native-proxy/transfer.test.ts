import { it, expect, vi } from "vitest";
import { createIdleTimer, mapUpstreamStatus } from "../../src/server/native-proxy/transfer.js";
it("renews the idle deadline on activity and stops on cleanup", () => {
  vi.useFakeTimers();
  try {
    const timer = createIdleTimer(100);
    timer.armIdleTimer();
    vi.advanceTimersByTime(90);
    timer.armIdleTimer();
    vi.advanceTimersByTime(99);
    expect(timer.idleAbort.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(timer.idleAbort.signal.reason).toMatchObject({ code: "network" });
    const cancelled = createIdleTimer(100);
    cancelled.armIdleTimer();
    cancelled.clearIdleTimer();
    vi.advanceTimersByTime(100);
    expect(cancelled.idleAbort.signal.aborted).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it.each([
  [401, "authentication_error"],
  [429, "rate_limit_error"],
] as const)("filters secrets from %i responses", async (status, type) => {
  const response = () =>
    Response.json({ error: { type } }, { status, headers: { "retry-after": "123" } });
  expect(await mapUpstreamStatus(response(), [])).toMatchObject({
    status,
    nativeType: type,
    retryAfter: "123",
  });
  expect(await mapUpstreamStatus(response(), ["error", "23"])).toMatchObject({
    status,
    nativeType: undefined,
    retryAfter: null,
  });
});
