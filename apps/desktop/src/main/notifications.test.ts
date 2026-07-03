import { describe, expect, it } from "vitest";
import { notificationFor } from "./notifications";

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

  it("notifies on refresh/backup completion but not on their (thrown) failure", () => {
    expect(notificationFor("refresh", 0)?.title).toBe("Snapshot refreshed");
    expect(notificationFor("backup", 0)?.title).toBe("Backup ready");
    expect(notificationFor("refresh", 1)).toBeNull();
    expect(notificationFor("backup", 1)).toBeNull();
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
