import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { clientConfigFor } from "./pg-client";
import { tlsEnv, tlsOptions } from "./pg-tls";

// What each setting means to a real server is in apps/cli/src/tls.integration.test.ts.
describe("the encryption that a connection string asks for", () => {
  const url = (params: string): string => `postgres://me:pw@db:5432/shop${params && `?${params}`}`;
  const unverified = { rejectUnauthorized: false };
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "branchkit-tls-"));
    for (const name of ["ca", "cert", "key"]) {
      writeFileSync(join(dir, name), `the ${name}`);
    }
  });
  afterAll(() => rmSync(dir, { recursive: true }));
  beforeEach(() => vi.stubEnv("PGSSLROOTCERT", undefined));
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["sslmode=disable", false, { PGSSLMODE: "disable" }],
    ["sslmode=allow", false, { PGSSLMODE: "allow" }],
    ["sslmode=prefer", false, { PGSSLMODE: "prefer" }],
    ["sslmode=require", unverified, { PGSSLMODE: "require" }],
    ["sslmode=no-verify", unverified, { PGSSLMODE: "require" }],
    ["sslmode=verify-full", {}, { PGSSLMODE: "verify-full", PGSSLROOTCERT: "system" }],
    ["sslrootcert=system", {}, { PGSSLMODE: "verify-full", PGSSLROOTCERT: "system" }],
    ["ssl=true", unverified, { PGSSLMODE: "require" }],
    ["ssl=1", unverified, { PGSSLMODE: "require" }],
    ["ssl=false", false, { PGSSLMODE: "disable" }],
    ["ssl=0", false, { PGSSLMODE: "disable" }],
    ["ssl=verify-full", {}, { PGSSLMODE: "verify-full", PGSSLROOTCERT: "system" }],
    // The last one counts, and `sslmode` goes before `ssl`.
    ["sslmode=disable&sslmode=require", unverified, { PGSSLMODE: "require" }],
    ["sslmode=require&ssl=false", unverified, { PGSSLMODE: "require" }],
  ])("%s", (params, options, env) => {
    expect(tlsOptions(url(params))).toEqual(options);
    expect(clientConfigFor(url(params), "shop").ssl).toEqual(options);
    expect(tlsEnv(url(params))).toEqual(env);
  });

  it.each(["", "schema=public", "sslmode="])("leaves it to $PGSSLMODE when it says nothing: %j", (params) => {
    expect(tlsOptions(url(params))).toBeUndefined();
    expect(tlsEnv(url(params))).toEqual({});
  });

  it("checks the CA of sslrootcert or $PGSSLROOTCERT, and the host only with verify-full", () => {
    const ca = join(dir, "ca");
    for (const mode of ["sslmode=require&", "sslmode=verify-ca&", ""]) {
      const options = tlsOptions(url(`${mode}sslrootcert=${ca}`));
      expect(options).toEqual({ ca: "the ca", checkServerIdentity: expect.any(Function) });
      expect(options && options.checkServerIdentity?.("another-host", {} as never)).toBeUndefined();
    }
    expect(tlsOptions(url(`sslmode=verify-full&sslrootcert=${ca}`))).toEqual({ ca: "the ca" });

    vi.stubEnv("PGSSLROOTCERT", ca);
    expect(tlsOptions(url("sslmode=verify-full"))).toEqual({ ca: "the ca" });
    expect(tlsEnv(url("sslmode=verify-ca"))).toEqual({ PGSSLMODE: "verify-ca", PGSSLROOTCERT: ca });
    expect(tlsOptions(url("sslmode=no-verify"))).toEqual(unverified);
  });

  it("takes a client certificate with its key, and encrypts because of it", () => {
    const [cert, key] = [join(dir, "cert"), join(dir, "key")];
    expect(tlsOptions(url(`sslcert=${cert}&sslkey=${key}`))).toEqual({ ...unverified, cert: "the cert", key: "the key" });
    expect(tlsEnv(url(`sslcert=${cert}&sslkey=${key}`))).toEqual({ PGSSLCERT: cert, PGSSLKEY: key, PGSSLMODE: "require" });
    // Prisma has its own use for `sslcert`, without a key.
    expect(tlsOptions(url(`sslmode=require&sslcert=${cert}`))).toEqual(unverified);
  });

  it("refuses what it can't do as asked", () => {
    expect(() => tlsOptions(url("sslmode=required"))).toThrow(
      new RefusalError('the connection string has sslmode "required" — use one of disable, allow, prefer, require, verify-ca, verify-full')
    );
    expect(() => tlsEnv(url("sslmode=verify-ca"))).toThrow(
      "sslmode=verify-ca needs the certificate of the CA to trust — add sslrootcert=<file>"
    );
    expect(() => tlsOptions(url(`sslrootcert=${join(dir, "gone")}`))).toThrow(
      `can't read the sslrootcert of the connection string, ${join(dir, "gone")} (ENOENT)`
    );
  });
});
