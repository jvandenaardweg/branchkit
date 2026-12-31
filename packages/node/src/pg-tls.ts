/**
 * Whether a connection string wants an encrypted connection, and whose certificate it trusts, by the rules of libpq
 * (https://www.postgresql.org/docs/current/libpq-ssl.html): the driver then does what pg_dump, pg_restore and psql do
 * with the same string.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ConnectionOptions } from "node:tls";

import { RefusalError } from "@branchkit/core/errors";
import { Client } from "pg";

const UNENCRYPTED = ["disable", "allow", "prefer"];
const MODES = [...UNENCRYPTED, "require", "verify-ca", "verify-full"];

/** The other ways to say it: `ssl` is for JDBC and node-postgres, and `no-verify` is what node-postgres calls `require`. */
const ALIASES: Record<string, string> = { "0": "disable", "1": "require", false: "disable", "no-verify": "require", true: "require" };

interface TlsSettings {
  /** The client's own certificate and its key, for a server that wants to see one. */
  client: { cert: string; key: string } | null;
  mode: string;
  /** The file with the CAs to trust, `system` for the usual ones, or null. */
  rootCert: string | null;
}

/** The CA that libpq trusts when none is named. */
function usualRootCert(): string | null {
  const file = join(homedir(), ".postgresql", "root.crt");

  return process.env.PGSSLROOTCERT || (existsSync(file) ? file : null);
}

/** Null when the string does not say anything about it: $PGSSLMODE then decides, for the driver and for the tools. */
function tlsSettings(connectionString: string): TlsSettings | null {
  const params = new URL(connectionString).searchParams;
  const param = (name: string): string | null => params.getAll(name).at(-1) || null;
  const cert = param("sslcert");
  const key = param("sslkey");
  const ownRootCert = param("sslrootcert");
  const fromFiles = ownRootCert || key ? "require" : null;
  const implied = ownRootCert === "system" ? "verify-full" : fromFiles;
  const said = param("sslmode") ?? param("ssl") ?? implied;

  if (said === null) {
    return null;
  }

  const mode = ALIASES[said] ?? said;

  if (!MODES.includes(mode)) {
    throw new RefusalError(`the connection string has sslmode "${said}" — use one of ${MODES.join(", ")}`, {
      code: "BAD_CONNECTION_STRING",
    });
  }

  const unchecked = said === "no-verify" || UNENCRYPTED.includes(mode);
  const rootCert = unchecked ? null : (ownRootCert ?? usualRootCert());

  if (rootCert === "system" && mode !== "verify-full") {
    // Anyone can get a certificate from the usual CAs, so without the host name it proves nothing. libpq refuses it too.
    throw new RefusalError(`sslrootcert=system needs sslmode=verify-full, not ${said}`, { code: "BAD_CONNECTION_STRING" });
  }

  if (mode === "verify-ca" && rootCert === null) {
    throw new RefusalError("sslmode=verify-ca needs the certificate of the CA to trust — add sslrootcert=<file> to the connection string", {
      code: "BAD_CONNECTION_STRING",
    });
  }

  return { client: cert && key ? { cert, key } : null, mode, rootCert };
}

function read(param: string, file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    throw new RefusalError(
      `can't read the ${param} of the connection string, ${resolve(file)} (${(error as NodeJS.ErrnoException).code})`,
      { code: "BAD_CONNECTION_STRING" }
    );
  }
}

/**
 * The driver's `ssl`. It can't try both ways, so `allow` and `prefer`, which are fine without encryption, connect without it.
 */
export function tlsOptions(connectionString: string): ConnectionOptions | false | undefined {
  const tls = tlsSettings(connectionString);

  if (tls === null) {
    return undefined;
  }

  const { client, mode, rootCert } = tls;

  if (UNENCRYPTED.includes(mode)) {
    return false;
  }

  const options: ConnectionOptions = {};

  if (client) {
    options.cert = read("sslcert", client.cert);
    options.key = read("sslkey", client.key);
  }

  if (rootCert !== null && rootCert !== "system") {
    options.ca = read("sslrootcert", rootCert);

    // For an empty file the driver would trust every usual CA instead.
    if (!options.ca.includes("CERTIFICATE-----")) {
      throw new RefusalError(`${resolve(rootCert)}, the sslrootcert to trust, has no certificate in it`, { code: "BAD_CONNECTION_STRING" });
    }
  }

  if (mode !== "verify-full") {
    if (rootCert === null) {
      options.rejectUnauthorized = false;
    } else {
      // The certificate has to be from that CA, for whatever host.
      options.checkServerIdentity = () => undefined;
    }
  }

  return options;
}

/** Whether a connection has to be encrypted; null when neither the string nor $PGSSLMODE says anything about it. */
export function asksForTls(connectionString: string): boolean | null {
  const options = tlsOptions(connectionString);
  const mode = process.env.PGSSLMODE;

  if (options === undefined && !mode) {
    return null;
  }

  // The driver takes `prefer` in $PGSSLMODE for more than it is.
  // oxlint-disable-next-line branchkit/pg-client-only-in-helper -- it never connects
  return Boolean(options ?? (mode !== "prefer" && new Client({}).ssl));
}

/** The same for pg_dump and pg_restore, which get the host and port on their command line. */
export function tlsEnv(connectionString: string): Record<string, string> {
  const tls = tlsSettings(connectionString);

  if (tls === null) {
    return {};
  }

  const { client, mode, rootCert } = tls;

  return {
    PGSSLMODE: mode,
    // The driver trusts the usual CAs when no other is named. libpq only does when told so. Empty is for no $PGSSLROOTCERT.
    PGSSLROOTCERT: rootCert ?? (mode === "verify-full" ? "system" : ""),
    ...(client === null ? {} : { PGSSLCERT: client.cert, PGSSLKEY: client.key }),
  };
}
