/**
 * Matching by value, not by name: find every setting in a checkout's env files that leads
 * to this project's databases, whatever the variable is called, and point it at another
 * one. Covers URLs (`DIRECT_URL`, `jdbc:postgresql://…`) and separate parts (`PGDATABASE`,
 * `DB_NAME` beside a `DB_HOST`), in every package of a monorepo. A setting that names
 * another database (`shop_test`) or another server is never touched.
 *
 * For `init`, `connectionsIn` goes the other way: it finds the databases that the files say in full how to reach, before
 * anybody said which one is the project's.
 */
import { existsSync, lstatSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

import { readDirEntries } from "@branchkit/core/adapters/adapter";
import { detectInjectionTarget, envFileProblem, isIgnored, setEnvKey } from "@branchkit/core/env-injection";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { pgConnectionParams } from "@branchkit/node/pg-connection-url";
import { tlsEnv } from "@branchkit/node/pg-tls";

import type { EnvSettings } from "./settings";

/** One `KEY=value` line of an env file. */
interface Entry {
  end: number;
  key: string;
  line: number;
  /** The quote that the value is in, or nothing. */
  quote: string;
  start: number;
  value: string;
}

/** A setting that leads to one of the project's databases. */
export interface EnvRef extends Entry {
  /** The database it names. */
  database: string;
  /** The env file, relative to the checkout. */
  file: string;
}

/**
 * A setting that names one of the project's databases on a host that a container knows a server by, such as `db` in Docker
 * Compose. That can be the project's server or another one, so it is never changed, and it is said.
 */
interface ContainerRef extends Pick<EnvRef, "database" | "file" | "key"> {
  host: string;
}

/** Which settings count as "this project": its server, and its base and branch databases. */
export interface Family {
  host: string;
  naming: NamingConfig;
  /** Databases with the name of a branch database that are something else (`shop_dev_tools`), where that is known. */
  others?: ReadonlySet<string>;
  port: number;
}

/** {@link Family}, with the env files its settings are in: those of a checkout, and of the primary one. */
export interface LookedAt extends Family {
  files: EnvFiles;
}

export function familyOf(connectionString: string, naming: NamingConfig): Family {
  const { host, port } = pgConnectionParams(connectionString);

  return { host: normalHost(host), naming, port };
}

export const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);
/** One spelling for this machine; a URL that names no host means it too. An IPv6 address has brackets only in a URL. */
export const normalHost = (host: string): string =>
  host === "" || LOOPBACK_HOSTS.has(host.toLowerCase()) ? "localhost" : host.toLowerCase().replace(/^\[(.+)\]$/, "$1");

/** A host of one word, as a service of Docker Compose has: from this machine that server is usually at localhost. */
export const isServiceName = (host: string): boolean => /^[a-z][\w-]*$/i.test(host) && !LOOPBACK_HOSTS.has(host.toLowerCase());

/** A host that a container knows a server by: a service, or the machine that runs the containers. */
const isContainersHost = (host: string): boolean => isServiceName(host) || /^host\.(?:docker|containers)\.internal$/i.test(host);

/** The base, or any branch database: a copied or older env file can name another branch's. */
export const isProjectDb = (naming: NamingConfig, database: string): boolean =>
  database === naming.baseDbName || database.startsWith(naming.devDbPrefix);

const isFamilyDb = ({ naming, others }: Family, database: string): boolean => isProjectDb(naming, database) && !others?.has(database);

// scheme (1), credentials, host:port (2), database (3)
const PG_URL = /^((?:jdbc:)?postgres(?:ql)?(?:\+\w+)?:\/\/(?:[^/?#]*@)?)([^/?#@]*)\/([^/?#]+)/i;
const HOST_PARAMETER = /[?&](?:host|hostaddr|port|dbname)=/i;
const NAME_KEY = /^(.*?)(?:PGDATABASE|(?:PG_|POSTGRES_)?(?:DATABASE|DB)_NAME|DB_DATABASE|POSTGRES_(?:DB|DATABASE)|PG_(?:DB|DATABASE))$/i;

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Where a setting leads: the database that it names, and the host that it names it on. `isHere`: that is the project's server. */
interface Lead {
  database: string;
  host: string;
  isHere: boolean;
}

/** Where a URL leads, or null for none. */
function urlLead(value: string, family: Family): Lead | null {
  const match = value.match(PG_URL);

  // Host/port/dbname parameters override the URL itself, differently per client: not ours to judge.
  if (!match || HOST_PARAMETER.test(value)) {
    return null;
  }

  const at = match[2].match(/^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/);
  // Several servers, or a port that is no number, are nobody's host.
  const host = safeDecode(at?.[1] ?? match[2]);
  const isHere = at !== null && normalHost(host) === family.host && (Number(at[2]) || 5432) === family.port;

  return { database: safeDecode(match[3]), host, isHere };
}

/**
 * One `keyword=value` of a connection string as libpq reads it: the keyword (1), then its value in quotes (2) or bare (3). In both,
 * a backslash takes the next character as it is.
 */
const KEYWORD = /\s*([a-z_]+)\s*=\s*(?:'((?:[^'\\]|\\.)*)'|(?!')((?:[^\s\\]|\\.)*))(?=\s|$)/giy;

/** The value of a keyword, and where it is in its connection string. */
interface Keyword {
  end: number;
  start: number;
  value: string;
}

/**
 * The keywords of a connection string in the form `host=localhost dbname=shop`, which Postgres' own programs and many drivers
 * take beside a URL. Also of one that leaves its database or its server to something else. Null for anything else.
 */
function connectionKeywords(value: string): Map<string, Keyword> | null {
  const keywords = new Map<string, Keyword>();
  let read = 0;

  // Each one starts where the one before it ended, and the first text that is none ends it.
  for (const [all, name, quoted, bare] of value.matchAll(KEYWORD)) {
    read += all.length;
    // The closing quote is not part of the value.
    const end = read - (quoted === undefined ? 0 : 1);
    const written = quoted ?? bare;

    keywords.set(name.toLowerCase(), { end, start: end - written.length, value: written.replaceAll(/\\(.)/g, "$1") });
  }

  // A bare value can end in a space that a backslash keeps.
  const isAll = read >= value.trimEnd().length;

  return isAll && ["dbname", "host", "hostaddr", "service"].some((name) => keywords.has(name)) ? keywords : null;
}

/** Those keywords when they name the database. Not with a service file, which can say anything about the server. */
function keywordsOf(value: string): Map<string, Keyword> | null {
  const keywords = connectionKeywords(value);

  return keywords?.has("dbname") && !keywords.has("service") ? keywords : null;
}

/** How a database is reached, as settings say it. What they leave out is as Postgres takes it. */
interface Reach {
  database: string;
  host?: string;
  password?: string;
  port?: string;
  user?: string;
}

/**
 * What keywords say about that. What they don't have is what libpq takes from a variable, which `beside` gives. An address wins
 * over a host, which is then only a name. An empty one is as Postgres takes it: libpq asks no variable for it.
 */
function reachOf(
  keywords: ReadonlyMap<string, Keyword>,
  beside: (variable: string) => string | undefined = () => undefined
): Partial<Reach> {
  const word = (name: string, variable: string): string | undefined => (keywords.get(name)?.value ?? beside(variable)) || undefined;

  return {
    database: word("dbname", "PGDATABASE"),
    host: word("hostaddr", "PGHOSTADDR") ?? word("host", "PGHOST"),
    password: word("password", "PGPASSWORD"),
    port: word("port", "PGPORT"),
    user: word("user", "PGUSER"),
  };
}

/** Whether a value is a connection string that names its database: a URL, or keywords. */
const isConnection = (value: string): boolean => PG_URL.test(value) || keywordsOf(value) !== null;

/** Whether a connection string says in full which database it leads to: no variable or parameter decides the server or the name. */
function namesDatabase(value: string): boolean {
  const match = value.match(PG_URL);

  return match === null
    ? keywordsOf(value) !== null && !value.includes("$")
    : !`${match[2]}${match[3]}`.includes("$") && !HOST_PARAMETER.test(value);
}

/**
 * Where a connection string of keywords leads, or null for none. What it leaves out is what libpq takes from the variables
 * beside it, and then this machine and 5432, as in a URL.
 */
function keywordLead(value: string, siblings: ReadonlyMap<string, string>, family: Family): Lead | null {
  const keywords = keywordsOf(value);

  if (keywords === null) {
    return null;
  }

  const { database = "", host = "", port = "5432" } = reachOf(keywords, (variable) => siblings.get(variable));

  return { database, host, isHere: normalHost(host) === family.host && port === String(family.port) };
}

/**
 * Where a bare name leads, or null in a variable that holds no database name: to the host and the port in the variables beside
 * it that start as it does. `host`: the one of those that is not the project's.
 */
function nameLead(key: string, value: string, siblings: ReadonlyMap<string, string>, family: Family): Lead | null {
  const prefix = key.match(NAME_KEY)?.[1].toUpperCase();

  if (prefix === undefined) {
    return null;
  }

  const elsewhere = [...siblings].flatMap(([name, text]) => {
    const part = name.toUpperCase().match(/^(.*?)(?:PG|POSTGRES_|PG_|DB_|DATABASE_)(HOST|PORT)$/);
    const isHost = part?.[2] === "HOST";
    const isOurs = part?.[1] !== prefix || (isHost ? normalHost(text) === family.host : Number(text) === family.port);

    return isOurs ? [] : [isHost ? text : ""];
  });

  return { database: value, host: elsewhere.find(Boolean) ?? "", isHere: elsewhere.length === 0 };
}

/** Where `key=value` leads when it names one of the project's databases: in a URL, in keywords, or as a bare name. Null for any other. */
function leadOf(key: string, value: string, siblings: ReadonlyMap<string, string>, family: Family): Lead | null {
  const lead = urlLead(value, family) ?? keywordLead(value, siblings, family) ?? nameLead(key, value, siblings, family);

  return lead !== null && isFamilyDb(family, lead.database) ? lead : null;
}

/**
 * The project database `key=value` names, or null. A bare name only counts in a variable
 * that holds a database name, and only while the host and port beside it are ours.
 */
export function databaseOf(key: string, value: string, siblings: ReadonlyMap<string, string>, family: Family): string | null {
  const lead = leadOf(key, value, siblings, family);

  return lead?.isHere ? lead.database : null;
}

/** A line for an env file. `text`: what is after its `=`, with the quotes and the comment, which say how a loader reads it. */
interface Line {
  key: string;
  text: string;
}

/** Those of `files`, the env files of one folder, that a loader reads for the app, in its order. */
const inLoadOrder = (files: string[]): string[] => LOADED.flatMap((name) => files.filter((file) => basename(file) === name));

/** What `files` of `root` set, read in that order as a loader does: a later file wins for each variable, and so does a later line. */
function settingsIn(root: string, files: string[]): Map<string, Entry & Line & { file: string }> {
  return new Map(
    files.flatMap((file) => {
      const text = readText(join(root, file));
      const written = text.split("\n");

      return parseEntries(text).map((entry) => {
        const line = written[entry.line];

        return [entry.key, { ...entry, file, text: line.slice(line.indexOf("=") + 1).trim() }] as const;
      });
    })
  );
}

/**
 * The lines that say how to reach the database that `ref` of the primary checkout at `main` only names: its host, port and
 * login, what kind of database it is, and a variable that one of those is made from. None for a URL, which says those itself,
 * and for keywords only a variable that they use. None from an `.envrc`, which a shell reads. `files`: the env files of the
 * folder of `ref`.
 */
function partsBeside(ref: EnvRef, main: string, files: string[]): Line[] {
  const isKeywords = keywordsOf(ref.value) !== null;
  const group = PG_URL.test(ref.value) || isKeywords ? null : groupOf(ref.key);

  if (group === null && !isKeywords) {
    return [];
  }

  const loaded = inLoadOrder(files);

  const lines = settingsIn(
    main,
    (loaded.includes(ref.file) ? loaded : [ref.file]).filter((file) => basename(file) !== ".envrc")
  );

  // Without a group these are keywords, which start from their own line.
  const taken = new Map([...lines].filter(([key]) => (group === null ? key === ref.key : partOf(key, group) !== undefined)));

  // A `Map` also gives what is added on the way, so this follows a variable that is made from another one in turn.
  for (const { value } of taken.values()) {
    for (const [, name] of value.matchAll(/\$\{?([A-Za-z_]\w*)/g)) {
      const made = lines.get(name);

      if (made !== undefined) {
        taken.set(name, made);
      }
    }
  }

  // In the order of the files: some loaders only know a variable that is set above the line that uses it.
  // Not the name itself, which a setting can be made from: that is written with the database of the branch.
  return [...lines.values()].filter(({ key }) => key !== ref.key && taken.has(key));
}

/** `value` leading to `database` instead, everything else in it (credentials, parameters) kept. */
export function redirected(value: string, database: string): string {
  if (PG_URL.test(value)) {
    return value.replace(PG_URL, (_all, head: string, server: string) => `${head}${server}/${encodeURIComponent(database)}`);
  }

  const name = keywordsOf(value)?.get("dbname");

  return name === undefined ? database : withKeyword(value, name, database);
}

/** `value`, a connection string of keywords, with `text` for one of them: in quotes where it was, or when it has to be. */
function withKeyword(value: string, { end, start }: Keyword, text: string): string {
  const escaped = text.replaceAll(/[\\']/g, String.raw`\$&`);
  const inQuotes = value[start - 1] === "'";

  return value.slice(0, start) + (inQuotes || /^[^\s\\']+$/.test(text) ? escaped : `'${escaped}'`) + value.slice(end);
}

function parseEntries(text: string): Entry[] {
  const entries: Entry[] = [];

  for (const [line, content] of text.split("\n").entries()) {
    const head = content.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=[ \t]*/);

    if (head) {
      const rest = content.slice(head[0].length);
      const quoted = rest.match(/^(["'`])(.*?)\1/);
      const value = quoted ? quoted[2] : rest.replace(/\s+#.*$/s, "").trimEnd();
      const start = head[0].length + (quoted ? 1 : 0);

      entries.push({ end: start + value.length, key: head[1], line, quote: quoted?.[1] ?? "", start, value });
    }
  }

  return entries;
}

/** A variable that is only for tests, such as `TEST_DATABASE_URL`. */
const FOR_TESTS = /(?:^|_)TEST(?:_|$)/i;
/** An env file that only a test run reads, such as `.env.test` or `.env.testing`. */
const TEST_FILE = /^\.env\.test(?:ing)?(?:\.|$)/;
/** A variable of another kind of database, such as `MONGO_DB_NAME`. */
const OTHER_KIND = /MONGO|MYSQL|MARIA|MSSQL|SQLITE|REDIS/i;
/** The parts that say what kind of database it is. */
const KIND_PARTS = ["CONNECTION", "DRIVER", "ENGINE", "DIALECT", "ADAPTER", "CLIENT", "TYPE"];
/** The end of a variable with a part of how to reach a database, or with its kind. What is before it says whose part it is. */
const PART_KEY = new RegExp(`^(.*?)(HOST|PORT|USER|USERNAME|PASSWORD|PASS|${KIND_PARTS.join("|")})$`);

/** The part that `key` holds of the database whose variables start with `group`, such as `HOST`. Undefined when it holds none. */
function partOf(key: string, group: string): string | undefined {
  const part = key.toUpperCase().match(PART_KEY);

  return part?.[1] === group ? part[2] : undefined;
}

/**
 * What the variables of one database start with, from the one with its name: `DB_` for `DB_DATABASE`, `PG` for `PGDATABASE`.
 * Null for a variable that names no Postgres database: another kind, or a longer word that only ends like one.
 */
function groupOf(key: string): string | null {
  const before = key.match(NAME_KEY)?.[1];

  return before === undefined || OTHER_KIND.test(key) || /[^_]$/.test(before)
    ? null
    : key.toUpperCase().replace(/(?:NAME|DATABASE|DB)$/, "");
}

/** What the settings say of the database whose variables start with `group`, by its part: `HOST`, `PORT`, its kind. Not what is empty. */
function partsOf(group: string, settings: Iterable<readonly [string, string]>): Map<string, string> {
  const parts = new Map<string, string>();

  for (const [key, value] of settings) {
    const part = partOf(key, group);

    if (part !== undefined && value !== "") {
      parts.set(part, value);
    }
  }

  return parts;
}

/** Whether those parts say that it is another kind of database than Postgres, as `DB_CONNECTION=mysql` does. */
const isOtherKind = (parts: ReadonlyMap<string, string>): boolean =>
  KIND_PARTS.some((name) => !/pg|postgres/i.test(parts.get(name) ?? "pg"));

/** Whether a line names a Postgres database by itself, as `DB_DATABASE=shop` does. */
const namesAlone = ({ key, value }: Pick<Entry, "key" | "value">): boolean => groupOf(key) !== null && /^[^\s/:@$=]+$/.test(value);

/** Whether a line names a Postgres database in a setting of its own, apart from a URL: by a name alone, or with keywords. Not one for tests. */
const namesApart = (entry: Pick<Entry, "key" | "value">): boolean =>
  !FOR_TESTS.test(entry.key) && (namesAlone(entry) || keywordsOf(entry.value) !== null);

/** A connection string that env files have in full. */
interface NamedConnection {
  /** The file that sets `key`. */
  file: string;
  /** False when it is put together from keywords, or from separate parts such as `DB_HOST` and `DB_DATABASE`: no variable there takes a URL. */
  isUrl: boolean;
  /** The variable that names the database. */
  key: string;
  url: string;
}

/** The URL for `reach`. Null when that has what no URL says: a socket's folder, several hosts, a password without a user. */
function urlOf({ database, host = "localhost", password, port = "5432", user }: Reach): string | null {
  if (!/^\d+$/.test(port) || /^\/|,/.test(host) || (password !== undefined && user === undefined)) {
    return null;
  }

  const login = user === undefined ? "" : `${encodeURIComponent(user)}${password === undefined ? "" : `:${encodeURIComponent(password)}`}@`;
  const server = `${host.includes(":") ? `[${host.replaceAll(/^\[|\]$/g, "")}]` : host}:${port}`;

  return `postgres://${login}${server}/${encodeURIComponent(database)}`;
}

/**
 * The URL that the database `database` makes with the parts of its `group` among `entries`. Null when those are for another
 * kind of database, leave something to a variable, or have what no URL says.
 */
function urlOfParts(group: string, database: string, entries: Entry[]): string | null {
  const parts = partsOf(
    group,
    entries.map(({ key, value }) => [key, value])
  );

  const unsaid = isOtherKind(parts) || [...parts.values()].some((value) => value.includes("$"));

  return unsaid
    ? null
    : urlOf({
        database,
        host: parts.get("HOST"),
        password: parts.get("PASSWORD") ?? parts.get("PASS"),
        port: parts.get("PORT"),
        user: parts.get("USER") ?? parts.get("USERNAME"),
      });
}

/**
 * The URL for a connection string of keywords, with what that says about encryption. Null when `value` is none, or leaves
 * something to a variable. `entries`: the settings beside it.
 */
function urlOfKeywords(value: string, entries: Entry[]): string | null {
  const keywords = keywordsOf(value);

  if (keywords === null) {
    return null;
  }

  const reach = reachOf(keywords, (key) => entries.find((entry) => entry.key === key)?.value);
  const { database } = reach;
  const isOpen = [value, ...Object.values(reach)].some((text) => text?.includes("$"));
  const url = database === undefined || isOpen ? null : urlOf({ ...reach, database });

  const tls = Object.values(TLS_PARAMS)
    .flat()
    .flatMap((name) => {
      const said = keywords.get(name)?.value;

      return said ? [`${name}=${encodeURIComponent(said)}`] : [];
    });

  return url === null || tls.length === 0 ? url : `${url}?${tls.join("&")}`;
}

/**
 * The databases that the env files `files` of one folder of `root` say in full how to reach, each with the variable that names
 * it: a Postgres URL under any name, and then keywords or separate parts. They are read as a loader reads them: `.env` first, a later file
 * wins for each variable, and so does a later line. Not those for tests or for another mode, such as `.env.testing`, nor one that
 * another variable decides.
 */
export function connectionsIn(root: string, files: string[]): NamedConnection[] {
  const entries = [...settingsIn(root, inLoadOrder(files)).values()].filter(({ key }) => !FOR_TESTS.test(key));
  const urls = entries.filter(({ value }) => /^postgres(?:ql)?:\/\//i.test(value) && namesDatabase(value) && !value.includes("$"));

  const made = entries.flatMap(({ file, key, value }) => {
    const url = namesAlone({ key, value }) ? urlOfParts(groupOf(key) as string, value, entries) : urlOfKeywords(value, entries);

    return url === null ? [] : [{ file, isUrl: false, key, url }];
  });

  return [...urls.map(({ file, key, value }) => ({ file, isUrl: true, key, url: value })), ...made];
}

/** Whether `path` is a regular file, or a link to one. Reading a named pipe waits until something writes to it. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const SKIPPED_DIRS = new Set(["node_modules", "dist", "build", "out", "target", "vendor", "venv", "coverage"]);
const MAX_DEPTH = 4;

/** Every env file of a checkout, relative to it, shallowest first. Templates (`.env.example`) and other checkouts inside it are left out. */
export async function envFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  let level = [root];

  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    // One by one, the thousands of folders of a large repo take longer than all the rest of a command.
    const listed = await Promise.all(level.map(readDirEntries));
    const next: string[] = [];

    for (const [index, dir] of level.entries()) {
      const entries = listed[index].toSorted((a, b) => a.name.localeCompare(b.name));

      if (dir !== root && entries.some((entry) => entry.name === ".git")) {
        continue;
      }

      for (const entry of entries) {
        if (entry.isDirectory) {
          if (!(entry.name.startsWith(".") || SKIPPED_DIRS.has(entry.name))) {
            next.push(join(dir, entry.name));
          }
        } else if (
          /^\.env(?:rc|\..+)?$/.test(entry.name) &&
          !/\.(?:example|sample|template|dist|defaults?|bak|vault)$/.test(entry.name) &&
          isFile(join(dir, entry.name))
        ) {
          files.push(relative(root, join(dir, entry.name)));
        }
      }
    }

    level = next;
  }

  return files;
}

/** The env files that checkouts have, by their root. As they were when this was made: look again after one can have been added. */
type EnvFiles = ReadonlyMap<string, string[]>;

export const lookForEnvFiles = async (...roots: string[]): Promise<EnvFiles> =>
  new Map(await Promise.all([...new Set(roots)].map(async (root) => [root, await envFiles(root)] as const)));

export function readText(path: string): string {
  try {
    return isFile(path) ? readFileSync(path, "utf8") : "";
  } catch {
    return "";
  }
}

/** What the env file at `path` sets `key` to (the last line wins, as in every loader); null when it does not, or to nothing. */
export const readEnvValue = (path: string, key: string): string | null =>
  parseEntries(readText(path)).findLast((entry) => entry.key === key)?.value || null;

interface FileScan {
  inContainers: ContainerRef[];
  /** Every key the file sets, whatever it points at. */
  keys: Map<string, string>;
  refs: EnvRef[];
}

/**
 * Whether a bare name in `key` is of a Postgres database, as far as the settings say: its variable, a kind beside it or a port
 * that is not Postgres' can say another kind. Only a setting for a container's host is asked this, as another kind of database
 * has such a host too. Beside the project's own host and port, a bare name counts as it is.
 */
function isPostgresName(key: string, siblings: ReadonlyMap<string, string>, family: Family): boolean {
  const group = groupOf(key);
  const parts = group === null ? null : partsOf(group, siblings);

  return parts !== null && !isOtherKind(parts) && [undefined, "5432", String(family.port)].includes(parts.get("PORT"));
}

function scanText(file: string, text: string, family: Family): FileScan {
  const entries = parseEntries(text);
  const keys = new Map(entries.map((entry) => [entry.key, entry.value]));

  const leads = entries.flatMap((entry) => {
    const lead = leadOf(entry.key, entry.value, keys, family);

    return lead === null ? [] : [{ entry, lead }];
  });

  return {
    inContainers: leads.flatMap(({ entry: { key, value }, lead: { database, host, isHere } }) =>
      !isHere && isContainersHost(host) && !FOR_TESTS.test(key) && (isConnection(value) || isPostgresName(key, keys, family))
        ? [{ database, file, host, key }]
        : []
    ),
    keys,
    refs: leads.flatMap(({ entry, lead }) => (lead.isHere ? [{ ...entry, database: lead.database, file }] : [])),
  };
}

/** What the env files of `root`, which `family` has to know, say. */
export function scanEnvFiles(root: string, family: LookedAt): Map<string, FileScan> {
  return new Map((family.files.get(root) as string[]).map((file) => [file, scanText(file, readText(join(root, file)), family)]));
}

/** The project database that `spot` leads to in the worktree at `root`; null when it leads elsewhere, or is not set. */
export function spotDatabase(root: string, spot: EnvSpot, family: Family): string | null {
  const { keys } = scanText(spot.file, readText(join(root, spot.file)), family);
  const value = keys.get(spot.key);

  return value === undefined ? null : databaseOf(spot.key, value, keys, family);
}

/** Whether `spot` is a setting for a container's host in the worktree at `root`, whichever of the project's databases it names. */
export const isForContainer = (root: string, spot: EnvSpot, family: Family): boolean =>
  scanText(spot.file, readText(join(root, spot.file)), family).inContainers.some(({ key }) => key === spot.key);

/** Every setting of a checkout that leads to one of the project's databases. */
export const findEnvRefs = (root: string, family: LookedAt): EnvRef[] =>
  [...scanEnvFiles(root, family).values()].flatMap((scan) => scan.refs);

/**
 * The databases that only the settings for tests name: `.env.test`, or a variable like `TEST_DATABASE_URL`. `spot`: where a
 * worktree's connection string goes, which is for the app whatever it is called.
 */
export function onlyForTests(settings: ReadonlyArray<{ database: string; file?: string; key: string }>, spot: EnvSpot): Set<string> {
  const isForTests = ({ file = "", key }: { file?: string; key: string }): boolean =>
    !(file === spot.file && key === spot.key) && (TEST_FILE.test(basename(file)) || FOR_TESTS.test(key));

  const forApps = new Set(settings.filter((setting) => !isForTests(setting)).map(({ database }) => database));

  return new Set(settings.flatMap(({ database }) => (forApps.has(database) ? [] : [database])));
}

/** The setting of the variable of `spot` that `holds`: the one in its file, else in another env file beside that. */
export function findBeside(root: string, spot: EnvSpot, family: LookedAt, holds: (ref: EnvRef) => boolean): EnvRef | undefined {
  const beside = findEnvRefs(root, family).filter((ref) => ref.key === spot.key && dirname(ref.file) === dirname(spot.file) && holds(ref));

  return beside.find((ref) => ref.file === spot.file) ?? beside.at(0);
}

/** The variables of an environment that lead to one of the project's databases. */
export function findVariables(environment: Record<string, string | undefined>, family: Family): Array<Pick<EnvRef, "database" | "key">> {
  const current = new Map(Object.entries(environment).filter((entry): entry is [string, string] => Boolean(entry[1])));

  return [...current].flatMap(([key, value]) => {
    const database = databaseOf(key, value, current, family);

    return database === null ? [] : [{ database, key }];
  });
}

/** True for a file that only applies to a test or production run. */
export const isOtherMode = (file: string): boolean =>
  TEST_FILE.test(basename(file)) || /^\.env\.(?:prod|production|staging|ci)(?:\.|$)/.test(basename(file));

/** Whether `file` can take a connection string in the worktree at `root`, without a chance that it is committed. That can be gone. */
export const isSafeFile = (root: string, file: string): boolean =>
  existsSync(root) && envFileProblem(root, file) === null && isIgnored(root, file);

/** What wins over `.env` in most loaders. */
const OVER_DOTENV = [".envrc", ".env.development.local", ".env.local", ".env.development"];
/** The env files of one folder that a loader reads for the app, in its order: a later one wins. */
const LOADED = [".env", ...OVER_DOTENV.toReversed()];

/**
 * The env file that `key` goes in at `root` when nobody chose one. That is `.env` when the primary checkout has it there and
 * in no other file: plain dotenv, which Prisma 7 and Drizzle projects use, reads nothing else. A worktree that has it in
 * another file already goes on with that. `isSafe`: {@link isSafeFile}, for a caller that asks more often. A primary checkout
 * that has `key` in no file reads separate settings, such as `DB_DATABASE`: then the file with the database's name counts.
 */
export function detectEnvFile(root: string, mainWorktreeRoot: string, key: string, isSafe = isSafeFile): string {
  const has = (dir: string, file: string): boolean => readEnvValue(join(dir, file), key) !== null;
  const lines = (file: string): Entry[] => parseEntries(readText(join(mainWorktreeRoot, file)));
  // This runs for every frame of the view, so it reads no file that can't change the answer.
  const dotenv = lines(".env");
  const hasKey = Boolean(dotenv.findLast((entry) => entry.key === key)?.value);
  const inParts = !hasKey && dotenv.some(namesApart) && !OVER_DOTENV.some((file) => has(mainWorktreeRoot, file));
  const names = (file: string): boolean => (inParts ? lines(file).some(namesApart) : has(mainWorktreeRoot, file));
  const isInDotenv = (hasKey || inParts) && !OVER_DOTENV.some((file) => names(file) || has(root, file)) && isSafe(root, ".env");

  return isInDotenv ? ".env" : detectInjectionTarget(root).targetFile;
}

/** Where a setting that can't be changed in place is overridden: the configured file at the root, `.env.local` in a package. */
function overrideFile(root: string, dir: string, injection: EnvSettings): { format: "dotenv" | "shell"; targetFile: string } {
  if (dir === ".") {
    return injection.autoDetect || !injection.targetFile
      ? detectInjectionTarget(root)
      : { format: injection.format ?? "dotenv", targetFile: injection.targetFile };
  }

  return { format: "dotenv", targetFile: join(dir, ".env.local") };
}

/** A place the configured variable is written: an env file, relative to the worktree, and the variable in it. */
interface EnvSpot {
  file: string;
  key: string;
}

/** Where `injection` puts a worktree's connection string. */
export function envSpot(root: string, injection: EnvSettings): EnvSpot {
  return { file: overrideFile(root, ".", injection).targetFile, key: injection.key };
}

/** Why the connection string can't be written to `file`, or null when it can. */
export function envSpotProblem(root: string, file: string): string | null {
  return (
    envFileProblem(root, file) ?? (existsSync(dirname(join(root, file))) ? null : `the folder of ${file} does not exist in this worktree`)
  );
}

/** Whether two paths in a worktree name one file, however they are spelled (`./.env.local`, or other capitals on macOS). */
function isSameFile(root: string, a: string, b: string): boolean {
  if (join(root, a) === join(root, b)) {
    return true;
  }

  const [one, other] = [a, b].map((file) => statSync(join(root, file), { throwIfNoEntry: false }));

  return one !== undefined && other !== undefined && one.ino === other.ino && one.dev === other.dev;
}

/** Whether `spot` leads to one of the project's databases in the worktree at `root`. */
const leadsToProject = (root: string, spot: EnvSpot, family: Family): boolean =>
  scanText(spot.file, readText(join(root, spot.file)), family).refs.some((ref) => ref.key === spot.key);

/**
 * After the setup switched from `from` to `to`: whether the worktree's line at `from` is left over, so
 * that nothing is lost once `to` holds the connection string. A line that leads elsewhere is the
 * user's own, a file git tracks is never edited, and a variable that another env file of the worktree
 * or the primary checkout still sets is an override `new` would write back.
 */
export function isLeftover(opts: { family: LookedAt; from: EnvSpot; mainWorktreeRoot: string; root: string; to: EnvSpot }): boolean {
  const { family, from, mainWorktreeRoot, root, to } = opts;

  if (
    (from.key === to.key && isSameFile(root, from.file, to.file)) ||
    !leadsToProject(root, from, family) ||
    envFileProblem(root, from.file) !== null
  ) {
    return false;
  }

  return (
    from.key === to.key ||
    !(
      findEnvRefs(mainWorktreeRoot, family).some((ref) => ref.key === from.key) ||
      findEnvRefs(root, family).some((ref) => ref.key === from.key && ref.file !== from.file)
    )
  );
}

/**
 * Take the line that sets `spot` to one of the project's databases out of its file; every other
 * byte stays, and a file with nothing else in it is removed, unless it is a link. Only once `keep` leads there too, so the worktree never ends up without one. Returns
 * whether a line was removed.
 */
export function removeLeftover(root: string, spot: EnvSpot, keep: EnvSpot, family: Family): boolean {
  if (!leadsToProject(root, keep, family)) {
    return false;
  }

  const path = join(root, spot.file);
  const text = readText(path);
  const gone = new Set(scanText(spot.file, text, family).refs.flatMap((ref) => (ref.key === spot.key ? [ref.line] : [])));

  if (gone.size === 0) {
    return false;
  }

  const rest = text
    .split("\n")
    .filter((_line, index) => !gone.has(index))
    .join("\n");

  // A file that held nothing else goes with its line: left empty, it would still be picked as the worktree's env file.
  if (rest.trim() === "" && !lstatSync(path).isSymbolicLink()) {
    rmSync(path);
  } else {
    writeFileSync(path, rest);
  }

  return true;
}

export interface RedirectResult {
  /** Settings changed, or overridden in another file, by file. */
  changed: Array<{ file: string; keys: string[] }>;
  /**
   * Settings left as they are in a file that may not be changed; `overriddenIn` is the file that overrides them, null when none
   * safely could. And those of {@link ContainerRef} that name another database, with their `host`.
   */
  left: Array<{ file: string; host?: string; key: string; overriddenIn: string | null; reason: string }>;
}

/** A setting that is overridden in another env file of the worktree. */
interface Override {
  /** What is written with it, where the file can take that. */
  beside: Line[];
  /** Why its own file can't be changed; null when the worktree has no such file. */
  reason: string | null;
  ref: EnvRef;
}

/**
 * The settings that only the primary checkout at `main` has, in the folders that the worktree at `root` has too. `scans`: what
 * the worktree's own env files say. The name of a database reaches nothing alone: its host, port and login come along, where the
 * worktree has none. What a file for tests or another mode sets is not the app's, in either checkout.
 */
function onlyInPrimary(root: string, main: string, family: LookedAt, scans: ReadonlyMap<string, FileScan>): Override[] {
  const files = (family.files.get(main) as string[]).filter((file) => !isOtherMode(file) && existsSync(join(root, dirname(file))));

  const isSet = (dir: string, key: string): boolean =>
    [...scans].some(([file, scan]) => dirname(file) === dir && !isOtherMode(file) && scan.keys.has(key));

  return files.flatMap((file) => {
    const dir = dirname(file);
    const inDir = files.filter((other) => dirname(other) === dir);

    return scanText(file, readText(join(main, file)), family)
      .refs.filter((ref) => !isSet(dir, ref.key))
      .map((ref) => ({ beside: partsBeside(ref, main, inDir).filter(({ key }) => !isSet(dir, key)), reason: null, ref }));
  });
}

/** Where an override goes: an env file of the worktree, and whether that is the one that the primary checkout has it in. */
interface Target {
  format: "dotenv" | "shell";
  isSame: boolean;
  targetFile: string;
}

/**
 * Where an override goes in the worktree at `root`. One that only the primary checkout has goes in the same file, for the same
 * reason as in `detectEnvFile`. At the root that is only a setting apart from a URL, which an app reads where it is. A URL
 * goes where the setup says.
 */
function overrideTarget(root: string, { reason, ref }: Override, injection: EnvSettings): Target {
  const dir = dirname(ref.file);

  const isSame = reason === null && basename(ref.file) === ".env" && (dir !== "." || !PG_URL.test(ref.value)) && isSafeFile(root, ref.file);

  return { isSame, ...(isSame ? { format: "dotenv", targetFile: ref.file } : overrideFile(root, dir, injection)) };
}

/**
 * The lines that override `ref` in the worktree at `root`: its own, and those beside it. Those hold a password and are as a
 * dotenv loader reads them, so they are not for a file that git can commit, nor for a shell. What the file sets already stays.
 */
function overriding({ beside, ref }: Override, database: string, root: string, { format, isSame, targetFile }: Target): Line[] {
  const value = redirected(ref.value, database);
  // A value with spaces, as a connection string of keywords is, only reads the same with the quotes of its line. A shell gets its own.
  const quote = format === "dotenv" && /\s/.test(value) ? ref.quote : "";
  const line = { key: ref.key, text: `${quote}${value}${quote}` };

  if (format !== "dotenv" || beside.length === 0 || !(isSame || isIgnored(root, targetFile))) {
    return [line];
  }

  const own = new Set(parseEntries(readText(join(root, targetFile))).map(({ key }) => key));
  const rest = beside.filter(({ key }) => !own.has(key));

  // A line that uses a variable goes below it: some loaders only know what is set above.
  return value.includes("$") ? [...rest, line] : [line, ...rest];
}

/**
 * Point every setting of the worktree at `database`. Files are changed in place where
 * that is safe; a setting in a file git tracks, or one only the primary checkout's
 * (ignored, so not checked out) env files have, is overridden in an ignored env file
 * beside it.
 */
export function redirectEnvFiles(opts: {
  database: string;
  family: LookedAt;
  /** The project names the env file, not somebody here: it gets no connection string unless git ignores it. */
  fromProject?: boolean;
  injection: EnvSettings;
  mainWorktreeRoot: string;
  worktreePath: string;
}): RedirectResult {
  const { database, family, injection, mainWorktreeRoot, worktreePath: root } = opts;
  const changed = new Map<string, Set<string>>();
  const left: RedirectResult["left"] = [];
  const note = (file: string, key: string): void => void changed.set(file, (changed.get(file) ?? new Set()).add(key));
  const scans = scanEnvFiles(root, family);
  const overrides: Override[] = [];

  for (const [file, { refs }] of scans) {
    const wrong = refs.filter((ref) => ref.database !== database);
    const problem = wrong.length === 0 ? null : envFileProblem(root, file);

    if (problem !== null) {
      overrides.push(...wrong.filter((ref) => !isOtherMode(ref.file)).map((ref) => ({ beside: [], reason: problem, ref })));
    } else if (wrong.length > 0) {
      const path = join(root, file);
      const text = readText(path);
      const lines = text.split("\n");

      for (const ref of scanText(file, text, family).refs.filter((entry) => entry.database !== database)) {
        const line = lines[ref.line];

        lines[ref.line] = line.slice(0, ref.start) + redirected(ref.value, database) + line.slice(ref.end);
        note(file, ref.key);
      }

      writeFileSync(path, lines.join("\n"));
    }
  }

  overrides.push(...(mainWorktreeRoot === root ? [] : onlyInPrimary(root, mainWorktreeRoot, family, scans)));

  for (const override of overrides) {
    const { reason, ref } = override;
    const target = overrideTarget(root, override, injection);
    const { isSame, targetFile } = target;
    const there = spotDatabase(root, { file: targetFile, key: ref.key }, family);

    if (there === null && readEnvValue(join(root, targetFile), ref.key) !== null) {
      // Overridden already, by the user and with a database that is not the project's: theirs to keep.
      continue;
    }

    const atRoot = dirname(ref.file) === ".";

    const writable =
      isSame || (envFileProblem(root, targetFile) === null && ((atRoot && !opts.fromProject) || isIgnored(root, targetFile)));

    const done = there === database;

    for (const line of writable && !done ? overriding(override, database, root, target) : []) {
      setEnvKey(join(root, targetFile), line.key, line.text, target.format);
      note(targetFile, line.key);
    }

    if (reason !== null || !(writable || done)) {
      left.push({
        file: ref.file,
        key: ref.key,
        overriddenIn: writable || done ? targetFile : null,
        reason: reason ?? `${targetFile} is not ignored by git`,
      });
    }
  }

  return {
    changed: [...changed].map(([file, keys]) => ({ file, keys: [...keys] })),
    left: [...left, ...inOtherContainers(scans.values(), database).map(leftAlone)],
  };
}

/** The settings for a container's host that lead to another database than `database`. Not in a file for another mode. */
export const inOtherContainers = (scans: Iterable<FileScan>, database: string): ContainerRef[] =>
  [...scans].flatMap((scan) => scan.inContainers).filter((ref) => ref.database !== database && !isOtherMode(ref.file));

/** `shop on the host "db"`: where a setting for a container leads. */
export const onHost = ({ database, host }: { database: string; host?: string }): string => `${database} on the host "${host}"`;

/** Such a setting as one that was left: it is never changed. */
const leftAlone = (ref: ContainerRef): RedirectResult["left"][number] => ({
  file: ref.file,
  host: ref.host,
  key: ref.key,
  overriddenIn: null,
  reason: `it leads to ${onHost(ref)}`,
});

/** The files a command started in `cwd` can read, nearest directory first; within one, the file that wins in most loaders first. */
function filesFrom(root: string, cwd: string, files: string[]): string[] {
  const rank = (file: string): number => {
    const index = [".envrc", ".env.development.local", ".env.local", ".env.development", ".env"].indexOf(basename(file));

    return index === -1 ? 9 : index;
  };

  const from = relative(root, cwd);

  const above = files.filter((file) => {
    const dir = dirname(file);

    return dir === "." || from === dir || from.startsWith(dir + sep);
  });

  const depth = (file: string): number => file.split(sep).length;

  return above.filter((file) => !isOtherMode(file)).toSorted((a, b) => depth(b) - depth(a) || rank(a) - rank(b));
}

export interface RunEnv {
  /**
   * Variables, without the configured one, that lead to the project in another env file, but elsewhere where the command runs: in the
   * file of its package, or without `file`, in its environment.
   */
  astray: Array<{ file?: string; key: string }>;
  /** Variables to set, so that they lead to the branch database. */
  env: Record<string, string>;
  /** The setting of the configured variable that is left alone: the package the command runs in has its own, for another database. */
  kept: { file: string; key: string } | null;
  /** Settings this overrides although they name another database, e.g. in `.env.test`. */
  overridden: Array<{ file: string; key: string }>;
}

/** What a URL says, in the variables that Postgres' own programs and most drivers go by for what they are not told. */
export function libpqVariables(url: string): Record<string, string> {
  const { hostname, password, pathname, port, username } = new URL(url);

  const said = {
    PGDATABASE: pathname.slice(1),
    PGHOST: hostname.replaceAll(/^\[|\]$/g, ""),
    PGPASSWORD: password,
    PGPORT: port,
    PGUSER: username,
  };

  return Object.fromEntries(Object.entries(said).flatMap(([key, value]) => (value === "" ? [] : [[key, safeDecode(value)]])));
}

/** Whether a command is one of the programs that go by those variables alone. */
export const isLibpqTool = (command = ""): boolean => /^(?:psql|pgcli|pg_\w+)$/.test(basename(command));

/** What says the same in a URL as the variables that `tlsEnv` gives. */
const TLS_PARAMS: Record<string, string[]> = {
  PGSSLCERT: ["sslcert"],
  PGSSLKEY: ["sslkey"],
  PGSSLMODE: ["sslmode", "ssl"],
  PGSSLROOTCERT: ["sslrootcert"],
};

/**
 * What a connection string says itself, in the variables of `libpqVariables`. Null when `value` is none. One of keywords counts
 * without a database too, which it then takes from those variables. What a service file says is not known here.
 */
function saidIn(value: string): Record<string, string> | null {
  if (/^postgres(?:ql)?(?:\+\w+)?:\/\//i.test(value)) {
    return URL.canParse(value) ? libpqVariables(value) : {};
  }

  const keywords = connectionKeywords(value);

  if (keywords === null) {
    return null;
  }

  if (keywords.has("service")) {
    return {};
  }

  const { database, host, password, port, user } = reachOf(keywords);
  const said = { PGDATABASE: database, PGHOST: host, PGPASSWORD: password, PGPORT: port, PGUSER: user };

  return Object.fromEntries(Object.entries(said).filter((pair): pair is [string, string] => pair[1] !== undefined));
}

/** Whether a setting leaves something about encryption to the variables that `ours` says. An empty one says nothing. */
function leavesTlsOpen(ours: Record<string, string>, value: string): boolean {
  const keywords = connectionKeywords(value);
  const params = new URLSearchParams(value.split("?")[1]);
  const says = (param: string): boolean => Boolean(keywords ? keywords.get(param)?.value : params.get(param));

  return Object.entries(TLS_PARAMS).some(([name, said]) => ours[name] && !said.some(says));
}

/** Whether `ours` would make an app encrypt its connection to the project, or check a certificate, where its own setting does not ask for it. */
const wouldEncrypt = (ours: Record<string, string>, value: string): boolean => ours.PGSSLMODE !== "disable" && leavesTlsOpen(ours, value);

/** Whether `ours` would lead a setting that is not the project's elsewhere: another value for one of them, or a connection string that leaves one open. */
function wouldMove(ours: Record<string, string>, key: string, value: string): boolean {
  if (key in ours) {
    return key === "PGHOST" ? normalHost(value) !== normalHost(ours[key]) : value !== ours[key];
  }

  const said = saidIn(value);

  if (said !== null) {
    // Without a port it means 5432 anyway.
    const open = ([name, own]: [string, string]): boolean => !(name in said || name in TLS_PARAMS || (name === "PGPORT" && own === "5432"));

    return leavesTlsOpen(ours, value) || Object.entries(ours).some(open);
  }

  return key === "PGSERVICE" || key === "PGHOSTADDR";
}

/**
 * A connection string with the login of `url`, ours, where it leaves that to variables (`${PGUSER}`): nothing expands those in a
 * real env file.
 */
function withLogin(value: string, url: string): string {
  if (PG_URL.test(value)) {
    const [credentials] = url.match(/\/\/([^/?#]*@)?/) as RegExpMatchArray;

    return value.replace(/\/\/[^/?#]*\$\{[^/?#]*@/, () => credentials);
  }

  const { PGPASSWORD: password = "", PGUSER: user = "" } = libpqVariables(url);

  // In keywords one after the other: the first changes where the second is.
  return Object.entries({ password, user }).reduce((text, [name, ours]) => {
    const keyword = keywordsOf(text)?.get(name);

    return keyword?.value.includes("${") ? withKeyword(text, keyword, ours) : text;
  }, value);
}

/**
 * The variables a command in `cwd` needs to reach `database`: those already in its
 * environment that lead to the project, those its env files would set, and the
 * configured one, unless the package it runs in sets that to another database. A package's
 * own variable is left to its own env file when another package gives the same name a
 * different meaning. The ones libpq goes by are added while nothing here counts on something else in them.
 */
export function envFor(opts: {
  /** What is started, when that is known. */
  command?: string;
  cwd: string;
  database: string;
  environment: Record<string, string | undefined>;
  family: LookedAt;
  key: string;
  mainWorktreeRoot: string;
  url: string;
  worktreePath: string;
}): RunEnv {
  const { database, family, worktreePath: root } = opts;
  // The worktree's own files, plus what the primary checkout's would have set: git ignores those, and `new` only writes what leads to the project.
  const scans: Map<string, Pick<FileScan, "keys" | "refs">> = scanEnvFiles(root, family);

  for (const [file, { keys, refs }] of opts.mainWorktreeRoot === root ? [] : scanEnvFiles(opts.mainWorktreeRoot, family)) {
    const own = scans.get(file);

    scans.set(file, {
      keys: new Map([...keys, ...(own?.keys ?? [])]),
      refs: [...(own?.refs ?? []), ...refs.filter((ref) => !own?.keys.has(ref.key))],
    });
  }

  // Of several lines that set a variable the last one counts, in every loader.
  for (const [file, { keys, refs }] of scans) {
    scans.set(file, { keys, refs: refs.filter((ref) => ref.value === keys.get(ref.key)) });
  }

  const leadTo = (value: string): string => withLogin(redirected(value, database), opts.url);

  const env = new Map<string, string>();
  const near = filesFrom(root, opts.cwd, [...scans.keys()]);
  const decided = new Set<string>();
  const elsewhere: Array<{ file?: string; key: string }> = [];
  const overridden: RunEnv["overridden"] = [];
  let kept: RunEnv["kept"] = null;

  for (const file of near) {
    const { keys, refs } = scans.get(file) as FileScan;

    for (const [key, value] of keys) {
      const ref = refs.find((entry) => entry.key === key);

      if (!decided.has(key) && ref) {
        env.set(key, leadTo(ref.value));
      } else if (!(decided.has(key) || ref) && key === opts.key && isConnection(value)) {
        // The checkout's own env file is where the setup belongs, so only a package's counts as a choice.
        if (dirname(file) !== "." && namesDatabase(value)) {
          kept = { file, key };
        } else {
          overridden.push({ file, key });
        }
      }

      if (!(decided.has(key) || ref) && value) {
        elsewhere.push({ file, key });
      }

      decided.add(key);
    }
  }

  // Deeper packages, for a command at the root that starts them all.
  const deeper = [...scans].filter(([file]) => !(near.includes(file) || isOtherMode(file)));

  for (const ref of deeper.flatMap(([, scan]) => scan.refs)) {
    const unanimous = deeper.every(([, scan]) => !scan.keys.has(ref.key) || scan.refs.some((entry) => entry.key === ref.key));

    if (unanimous && !decided.has(ref.key)) {
      env.set(ref.key, leadTo(ref.value));
    }
  }

  // What is already in the environment wins over env files in every loader, so it decides.
  const leading = new Set(findVariables(opts.environment, family).map(({ key }) => key));

  for (const [key, value] of Object.entries(opts.environment)) {
    if (value && leading.has(key)) {
      env.set(key, redirected(value, database));
    } else if (value) {
      env.delete(key);
      elsewhere.push({ key });
    }
  }

  // Already in the environment, it beats the package's file whatever this does: then it leads to the branch.
  if (kept !== null && env.has(opts.key)) {
    overridden.push(kept);
    kept = null;
  }

  if (kept === null) {
    env.set(opts.key, env.get(opts.key) ?? opts.url);
    const tool = isLibpqTool(opts.command);
    const tls = tlsEnv(opts.url);
    // These two are fine without encryption, which libpq is anyway. In a variable, node-postgres takes `prefer` for a must.
    const optional = ["allow", "prefer"].includes(tls.PGSSLMODE);
    const ours = { ...libpqVariables(opts.url), ...(optional && !tool ? {} : tls) };
    const environment = Object.entries(opts.environment).map(([key, value]) => ({ key, leads: leading.has(key), value }));

    const inFiles = [...scans.values()].flatMap(({ keys, refs }) =>
      [...keys].map(([key, value]) => ({ key, leads: refs.some((ref) => ref.key === key), value }))
    );

    // These read no other setting, so nothing else can be led elsewhere.
    if (
      tool ||
      ![...environment, ...inFiles].some(
        ({ key, leads, value }) => value && (leads ? wouldEncrypt(ours, value) : wouldMove(ours, key, value))
      )
    ) {
      for (const [key, value] of Object.entries(ours)) {
        env.set(key, value);
      }
    }
  }

  for (const [file, scan] of scans) {
    for (const [key, value] of scan.keys) {
      if (env.has(key) && isOtherMode(file) && isConnection(value) && !scan.refs.some((ref) => ref.key === key)) {
        overridden.push({ file, key });
      }
    }
  }

  const ofProject = new Set([...scans.values()].flatMap(({ refs }) => refs.map(({ key }) => key)));
  const astray = elsewhere.filter(({ key }) => key !== opts.key && ofProject.has(key) && !env.has(key));

  return { astray, env: Object.fromEntries(env), kept, overridden };
}
