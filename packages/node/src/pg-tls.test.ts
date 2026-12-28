import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { clientConfigFor } from "./pg-client";
import { asksForTls, tlsEnv, tlsOptions } from "./pg-tls";

// What each setting means to a real server is in apps/cli/src/tls.integration.test.ts.
describe("the encryption that a connection string asks for", () => {
  const url = (params: string): string => `postgres://me:pw@db:5432/shop${params && `?${params}`}`;
  const unverified = { rejectUnauthorized: false };
  const CA = "-----BEGIN CERTIFICATE-----";
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "branchkit-tls-"));

    for (const name of ["ca", "cert", "key"]) {
      writeFileSync(join(dir, name), name === "ca" ? CA : `the ${name}`);
    }
  });

  afterAll(() => rmSync(dir, { recursive: true }));

  beforeEach(() => {
    vi.stubEnv("PGSSLROOTCERT", undefined);
    vi.stubEnv("HOME", dir);
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["sslmode=disable", false, { PGSSLMODE: "disable", PGSSLROOTCERT: "" }],
    ["sslmode=allow", false, { PGSSLMODE: "allow", PGSSLROOTCERT: "" }],
    ["sslmode=prefer", false, { PGSSLMODE: "prefer", PGSSLROOTCERT: "" }],
    ["sslmode=require", unverified, { PGSSLMODE: "require", PGSSLROOTCERT: "" }],
    ["sslmode=no-verify", unverified, { PGSSLMODE: "require", PGSSLROOTCERT: "" }],
    ["sslmode=verify-full", {}, { PGSSLMODE: "verify-full", PGSSLROOTCERT: "system" }],
    ["sslrootcert=system", {}, { PGSSLMODE: "verify-full", PGSSLROOTCERT: "system" }],
    ["ssl=true", unverified, { PGSSLMODE: "require", PGSSLROOTCERT: "" }],
    ["ssl=1", unverified, { PGSSLMODE: "require", PGSSLROOTCERT: "" }],
    ["ssl=false", false, { PGSSLMODE: "disable", PGSSLROOTCERT: "" }],
    ["ssl=0", false, { PGSSLMODE: "disable", PGSSLROOTCERT: "" }],
    ["ssl=verify-full", {}, { PGSSLMODE: "verify-full", PGSSLROOTCERT: "system" }],
    // The last one counts, and `sslmode` goes before `ssl`.
    ["sslmode=disable&sslmode=require", unverified, { PGSSLMODE: "require", PGSSLROOTCERT: "" }],
    ["sslmode=require&ssl=false", unverified, { PGSSLMODE: "require", PGSSLROOTCERT: "" }],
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

      expect(options).toEqual({ ca: CA, checkServerIdentity: expect.any(Function) });
      expect(options && options.checkServerIdentity?.("another-host", {} as never)).toBeUndefined();
    }

    expect(tlsOptions(url(`sslmode=verify-full&sslrootcert=${ca}`))).toEqual({ ca: CA });

    vi.stubEnv("PGSSLROOTCERT", ca);
    expect(tlsOptions(url("sslmode=verify-full"))).toEqual({ ca: CA });
    expect(tlsEnv(url("sslmode=verify-ca"))).toEqual({ PGSSLMODE: "verify-ca", PGSSLROOTCERT: ca });
    expect(tlsOptions(url("sslmode=no-verify"))).toEqual(unverified);
    expect(tlsEnv(url("sslmode=no-verify"))).toEqual({ PGSSLMODE: "require", PGSSLROOTCERT: "" });
  });

  it("checks the CA in the home folder when no other is named, as libpq does", () => {
    const home = join(dir, "home");
    const ca = join(home, ".postgresql", "root.crt");

    mkdirSync(join(home, ".postgresql"), { recursive: true });
    writeFileSync(ca, `${CA} at home`);
    vi.stubEnv("HOME", home);

    expect(tlsOptions(url("sslmode=require"))).toEqual({ ca: `${CA} at home`, checkServerIdentity: expect.any(Function) });
    expect(tlsEnv(url("sslmode=verify-full"))).toEqual({ PGSSLMODE: "verify-full", PGSSLROOTCERT: ca });
    expect(tlsOptions(url(`sslmode=verify-full&sslrootcert=${join(dir, "ca")}`))).toEqual({ ca: CA });
    expect(tlsOptions(url("sslmode=no-verify"))).toEqual(unverified);

    writeFileSync(ca, "");

    expect(() => tlsOptions(url("sslmode=require"))).toThrow(
      new RefusalError(`${ca}, the sslrootcert to trust, has no certificate in it`, { code: "BAD_CONNECTION_STRING" })
    );
  });

  it("does not trust the usual CAs without the host name", () => {
    for (const mode of ["require", "verify-ca"]) {
      const refused = `sslrootcert=system needs sslmode=verify-full, not ${mode}`;

      vi.stubEnv("PGSSLROOTCERT", undefined);

      expect(() => tlsOptions(url(`sslmode=${mode}&sslrootcert=system`))).toThrow(
        new RefusalError(refused, { code: "BAD_CONNECTION_STRING" })
      );

      expect(() => tlsEnv(url(`sslmode=${mode}&sslrootcert=system`))).toThrow(new RefusalError(refused, { code: "BAD_CONNECTION_STRING" }));
      vi.stubEnv("PGSSLROOTCERT", "system");
      expect(() => tlsOptions(url(`sslmode=${mode}`))).toThrow(new RefusalError(refused, { code: "BAD_CONNECTION_STRING" }));
    }

    expect(tlsOptions(url("sslmode=verify-full"))).toEqual({});
    expect(tlsOptions(url("sslmode=disable"))).toBe(false);
    expect(tlsEnv(url("sslmode=disable"))).toEqual({ PGSSLMODE: "disable", PGSSLROOTCERT: "" });
  });

  it("takes a client certificate with its key, and encrypts because of it", () => {
    const [cert, key] = [join(dir, "cert"), join(dir, "key")];

    expect(tlsOptions(url(`sslcert=${cert}&sslkey=${key}`))).toEqual({ ...unverified, cert: "the cert", key: "the key" });

    expect(tlsEnv(url(`sslcert=${cert}&sslkey=${key}`))).toEqual({
      PGSSLCERT: cert,
      PGSSLKEY: key,
      PGSSLMODE: "require",
      PGSSLROOTCERT: "",
    });

    // Prisma has its own use for `sslcert`, without a key.
    expect(tlsOptions(url(`sslmode=require&sslcert=${cert}`))).toEqual(unverified);
  });

  it.each(["require", "verify-ca", "verify-full"])("sslmode=%s refuses a CA file without a certificate", (mode) => {
    const file = join(dir, "no-ca");

    for (const text of ["", "\n", "the ca", "-----BEGIN PRIVATE KEY-----"]) {
      writeFileSync(file, text);

      expect(() => tlsOptions(url(`sslmode=${mode}&sslrootcert=${file}`))).toThrow(
        new RefusalError(`${file}, the sslrootcert to trust, has no certificate in it`, { code: "BAD_CONNECTION_STRING" })
      );
    }
  });

  it("refuses what it can't do as asked", () => {
    expect(() => tlsOptions(url("sslmode=required"))).toThrow(
      new RefusalError(
        'the connection string has sslmode "required" — use one of disable, allow, prefer, require, verify-ca, verify-full',
        { code: "BAD_CONNECTION_STRING" }
      )
    );

    expect(() => tlsEnv(url("sslmode=verify-ca"))).toThrow(
      "sslmode=verify-ca needs the certificate of the CA to trust — add sslrootcert=<file>"
    );

    expect(() => tlsOptions(url(`sslrootcert=${join(dir, "gone")}`))).toThrow(
      `can't read the sslrootcert of the connection string, ${join(dir, "gone")} (ENOENT)`
    );
  });

  it.each([
    ["sslmode=require", undefined, true],
    ["sslmode=no-verify", undefined, true],
    ["sslmode=prefer", "require", false],
    ["sslmode=disable", undefined, false],
    ["", "require", true],
    ["", "prefer", false],
    ["", "disable", false],
    ["", undefined, null],
    ["", "", null],
  ])("has to be there, may be left out, or is not mentioned: %j with $PGSSLMODE %j", (params, mode, asked) => {
    vi.stubEnv("PGSSLMODE", mode);
    expect(asksForTls(url(params))).toBe(asked);
  });
});
