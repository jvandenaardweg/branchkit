import { beforeEach, describe, expect, it, vi } from "vitest";

const electronMock = vi.hoisted(() => {
  const state = { supported: true, instances: [] as Array<{ spec: unknown; show: ReturnType<typeof vi.fn> }> };

  class FakeNotification {
    spec: unknown;
    show = vi.fn();
    constructor(spec: unknown) {
      this.spec = spec;
      state.instances.push({ spec, show: this.show });
    }
    static isSupported(): boolean {
      return state.supported;
    }
  }

  return { state, FakeNotification };
});

vi.mock("electron", () => ({ Notification: electronMock.FakeNotification }));

import { notifyDbDown, showNotification } from "./notifications";

beforeEach(() => {
  electronMock.state.supported = true;
  electronMock.state.instances.length = 0;
});

describe("showNotification", () => {
  it("is a no-op for a null spec (constructs no notification)", () => {
    showNotification(null);
    expect(electronMock.state.instances).toHaveLength(0);
  });

  it("is a no-op on unsigned dev builds where notifications are unsupported", () => {
    electronMock.state.supported = false;
    showNotification({ title: "Promote complete", body: "done" });
    expect(electronMock.state.instances).toHaveLength(0);
  });

  it("constructs and shows the native notification when supported", () => {
    const spec = { title: "Promote complete", body: "done" };

    showNotification(spec);
    expect(electronMock.state.instances).toHaveLength(1);
    expect(electronMock.state.instances[0].spec).toBe(spec);
    expect(electronMock.state.instances[0].show).toHaveBeenCalledTimes(1);
  });
});

describe("notifyDbDown", () => {
  it("is a no-op when notifications are unsupported", () => {
    electronMock.state.supported = false;
    notifyDbDown("my-project");
    expect(electronMock.state.instances).toHaveLength(0);
  });

  it("shows a Postgres-unreachable notification naming the project", () => {
    notifyDbDown("my-project");
    expect(electronMock.state.instances).toHaveLength(1);
    expect(electronMock.state.instances[0].spec).toMatchObject({ title: "Postgres unreachable" });
    expect((electronMock.state.instances[0].spec as { body: string }).body).toContain("my-project");
    expect(electronMock.state.instances[0].show).toHaveBeenCalledTimes(1);
  });
});
