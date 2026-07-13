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

import { notificationFor, notifyDbDown, showNotification } from "./notifications";

beforeEach(() => {
  electronMock.state.supported = true;
  electronMock.state.instances.length = 0;
});

describe("notificationFor", () => {
  it("notifies on promote success and failure (failure warns about the base)", () => {
    expect(notificationFor("promote", 0)?.title).toBe("Promote complete");
    expect(notificationFor("promote", 1)).toMatchObject({ title: "Promote failed" });
    expect(notificationFor("promote", 1)?.body).toMatch(/base/i);
  });

  it("notifies on restore success and failure (failure warns about the base)", () => {
    expect(notificationFor("restoreBackup", 0)?.title).toBe("Restore complete");
    expect(notificationFor("restoreBackup", 1)).toMatchObject({ title: "Restore failed" });
    expect(notificationFor("restoreBackup", 1)?.body).toMatch(/base/i);
  });

  it("notifies on refresh/backup completion AND on their failure", () => {
    expect(notificationFor("refresh", 0)?.title).toBe("Snapshot refreshed");
    expect(notificationFor("backup", 0)?.title).toBe("Backup ready");
    expect(notificationFor("refresh", 1)?.title).toBe("Refresh failed");
    expect(notificationFor("backup", 1)?.title).toBe("Backup failed");
  });

  it("notifies on collation repair success and failure", () => {
    expect(notificationFor("repairCollation", 0)?.title).toBe("Collation repaired");
    expect(notificationFor("repairCollation", 1)?.title).toBe("Collation repair failed");
  });

  it("stays silent on fast-op success but surfaces their FAILURE (tray has no activity log)", () => {
    expect(notificationFor("create", 0)).toBeNull();
    expect(notificationFor("drop", 0)).toBeNull();
    expect(notificationFor("dropBackup", 0)).toBeNull();
    expect(notificationFor("create", 1)).toMatchObject({ title: "create failed" });
    expect(notificationFor("drop", 1)?.title).toBe("drop failed");
    expect(notificationFor("dropBackup", 1)?.title).toBe("dropBackup failed");
  });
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
