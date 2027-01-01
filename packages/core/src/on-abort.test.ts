import { describe, expect, it, vi } from "vitest";

import { onAbort } from "./on-abort";

describe("onAbort", () => {
  it("stops once when the signal is aborted later", () => {
    const stop = vi.fn<() => void>();
    const run = new AbortController();

    onAbort(run.signal, stop);
    expect(stop).not.toHaveBeenCalled();
    run.abort();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("stops at once when the signal was aborted before", () => {
    const stop = vi.fn<() => void>();

    onAbort(AbortSignal.abort(), stop);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("does nothing any more when it is taken back, or without a signal", () => {
    const stop = vi.fn<() => void>();
    const run = new AbortController();

    onAbort(run.signal, stop)();
    onAbort(undefined, stop)();
    run.abort();
    expect(stop).not.toHaveBeenCalled();
  });
});
