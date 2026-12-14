import { describe, expect, it } from "vitest";

import { isLocalConnectionString } from "./context";

describe("isLocalConnectionString", () => {
  it.each([
    "postgres://localhost/app",
    "postgres://user:pw@LOCALHOST:5432/app",
    "postgres://127.0.0.1:5432/app",
    "postgres://[::1]:5432/app",
    "postgres:///app?host=/var/run/postgresql",
    "postgres://%2Fvar%2Frun%2Fpostgresql/app",
    "postgres:///app",
  ])("accepts %s", (url) => {
    expect(isLocalConnectionString(url, {})).toBe(true);
  });

  it.each([
    "postgres://db.example.com/app",
    // The driver dials the host PARAMETER, not the URL's hostname.
    "postgres://localhost/app?host=db.example.com",
    "postgres://localhost/app?hostaddr=10.0.0.9",
    "postgres://db.example.com,localhost/app",
    "postgres://localhost,db.example.com/app",
    "not a url",
  ])("refuses %s", (url) => {
    expect(isLocalConnectionString(url, {})).toBe(false);
  });

  it("resolves a missing host through $PGHOST, like the driver", () => {
    expect(isLocalConnectionString("postgres:///app", { PGHOST: "db.example.com" })).toBe(false);
    expect(isLocalConnectionString("postgres:///app", { PGHOST: "localhost" })).toBe(true);
  });
});
