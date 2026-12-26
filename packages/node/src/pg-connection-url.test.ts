import { userInfo } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import { pgConnectionParams, serverAddressOf } from "./pg-connection-url";

describe("pgConnectionParams", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["postgres://me:p%40ss@db:5433/app", { host: "db", password: "p@ss", port: 5433, user: "me" }],
    ["postgres:///app", { host: "localhost", password: "", port: 5432, user: userInfo().username }],
    ["postgres://me@[::1]:5433/app", { host: "::1", password: "", port: 5433, user: "me" }],
    ["postgres://me@%2Fvar%2Frun%2Fpostgresql/app", { host: "/var/run/postgresql", password: "", port: 5432, user: "me" }],
  ])("gives what a connection takes for %s", (url, params) => {
    vi.stubEnv("PGUSER", undefined);
    expect(pgConnectionParams(url)).toEqual(params);
  });

  it("takes the role from $PGUSER where the URL names none, as psql does", () => {
    vi.stubEnv("PGUSER", "reader");
    expect(pgConnectionParams("postgres:///app").user).toBe("reader");
    expect(pgConnectionParams("postgres://me@localhost/app").user).toBe("me");
  });
});

it("serverAddressOf writes a server as people do, with brackets around an IPv6 address alone", () => {
  expect(serverAddressOf({ host: "localhost", port: 5432 })).toBe("localhost:5432");
  expect(serverAddressOf({ host: "::1", port: 5432 })).toBe("[::1]:5432");
  expect(serverAddressOf({ host: "/tmp/a:b", port: 5432 })).toBe("/tmp/a:b:5432");
});
