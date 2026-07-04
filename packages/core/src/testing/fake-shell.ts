import { EventEmitter } from "node:events";

/**
 * Stateful in-memory double for the `child_process` boundary that
 * {@link ../worktree-db} shells out to: `git`, and `docker exec psql` against a
 * Postgres server (plus `docker run`/`rm` for the helper container and
 * `docker exec pg_dump | pg_restore` via spawn).
 *
 * It interprets the exact SQL worktree-db emits so the tests exercise the real
 * statement-building, LIKE-escaping and orchestration — not a hand-rolled
 * shortcut. Lives under testing/ so it is excluded from coverage.
 */
export type AppliedState = string[] | "missing" | "error";

/** Minimal ChildProcess-shaped double: enough for streamDumpRestore's two consumers. */
type FakeChild = EventEmitter & {
  kill: () => void;
  stdin: unknown;
  stdout: { pipe: () => void };
};

/** Reverse worktree-db's LIKE escaping: pattern back to a literal prefix. */
function unescapeLikePrefix(pattern: string): string {
  return pattern.replace(/%$/, "").replace(/\\_/g, "_").replace(/\\%/g, "%").replace(/\\\\/g, "\\");
}

export class FakeShell {
  dbs = new Set<string>();
  /** Raw JSON string exactly as stored by a COMMENT statement (already unescaped). */
  comments = new Map<string, string>();
  applied = new Map<string, AppliedState>();

  // --- git config -----------------------------------------------------------
  worktreeRoot = "/repo/main";
  /** Output of `git worktree list --porcelain`. */
  porcelain = "worktree /repo/main\nbranch refs/heads/main\n";
  branchByPath = new Map<string, string>();
  insideByPath = new Map<string, string>();

  // --- call logs ------------------------------------------------------------
  execCalls: Array<{ args: string[]; file: string }> = [];
  spawnCalls: Array<{ args: string[]; file: string }> = [];
  sqlLog: string[] = [];

  // --- spawn (pg_dump | pg_restore) control ---------------------------------
  dumpExit = 0;
  restoreExit = 0;
  dumpError: Error | null = null;
  restoreError: Error | null = null;
  /** Database names for which a COMMENT statement should fail (to exercise catch paths). */
  failCommentDbs = new Set<string>();
  private lastDumpFrom: string | null = null;

  seed(dbNames: string[]): this {
    for (const name of dbNames) {
      this.dbs.add(name);
    }
    return this;
  }

  setComment(db: string, meta: Record<string, unknown>): this {
    this.dbs.add(db);
    this.comments.set(db, JSON.stringify(meta));
    return this;
  }

  setApplied(db: string, state: AppliedState): this {
    if (state !== "missing") {
      this.dbs.add(db);
    }
    this.applied.set(db, state);
    return this;
  }

  execFileSync = (file: string, args: string[] = []): string => {
    this.execCalls.push({ args, file });
    if (file === "git") {
      return this.git(args);
    }
    if (file === "docker") {
      return this.docker(args);
    }
    throw new Error(`FakeShell: unexpected execFileSync of "${file}"`);
  };

  // Minimal ChildProcess-shaped double for the two consumers in streamDumpRestore.
  spawn = (file: string, args: string[] = []): FakeChild => {
    this.spawnCalls.push({ args, file });
    const child = new EventEmitter() as FakeChild;
    child.stdout = { pipe: () => undefined };
    child.stdin = {};
    child.kill = () => undefined;

    const isDump = args.includes("pg_dump");
    const isRestore = args.includes("pg_restore");
    if (isDump) {
      this.lastDumpFrom = args[args.length - 1];
    }
    setImmediate(() => {
      if (isDump) {
        if (this.dumpError) {
          child.emit("error", this.dumpError);
        } else {
          child.emit("close", this.dumpExit);
        }
        return;
      }
      if (isRestore) {
        if (this.restoreError) {
          child.emit("error", this.restoreError);
          return;
        }
        if (this.dumpExit === 0 && this.restoreExit === 0) {
          const dIdx = args.indexOf("-d");
          const to = dIdx >= 0 ? args[dIdx + 1] : "";
          if (this.lastDumpFrom && to) {
            const src = this.applied.get(this.lastDumpFrom);
            this.applied.set(to, Array.isArray(src) ? [...src] : []);
            this.dbs.add(to);
          }
        }
        child.emit("close", this.restoreExit);
      }
    });
    return child;
  };

  private git(args: string[]): string {
    const stripped = args[0] === "-C" ? args.slice(2) : args;
    const path = args[0] === "-C" ? args[1] : this.worktreeRoot;
    const sub = stripped.join(" ");
    if (sub === "rev-parse --show-toplevel") {
      return `${this.worktreeRoot}\n`;
    }
    if (sub === "worktree list --porcelain") {
      return this.porcelain;
    }
    if (sub === "rev-parse --abbrev-ref HEAD") {
      const branch = this.branchByPath.get(path);
      if (branch === undefined) {
        throw new Error(`FakeShell: no branch configured for path ${path}`);
      }
      return `${branch}\n`;
    }
    if (sub === "rev-parse --is-inside-work-tree") {
      return `${this.insideByPath.get(path) ?? "true"}\n`;
    }
    throw new Error(`FakeShell: unhandled git command: ${sub}`);
  }

  private docker(args: string[]): string {
    if (args[0] === "run") {
      return "fake-helper-container\n";
    }
    if (args[0] === "rm") {
      return "";
    }
    if (args[0] === "exec") {
      let i = 1;
      if (args[i] === "-i") {
        i += 1;
      }
      // args[i] = container id, args[i + 1] = tool, rest = tool args (incl. -h/-p/-U and trailing db)
      const tool = args[i + 1];
      const toolArgs = args.slice(i + 2);
      if (tool === "psql") {
        return this.psql(toolArgs);
      }
      throw new Error(`FakeShell: docker exec of unexpected tool "${tool}"`);
    }
    throw new Error(`FakeShell: unhandled docker command: ${args[0]}`);
  }

  private psql(toolArgs: string[]): string {
    const sqls: string[] = [];
    let db = "postgres";
    for (let i = 0; i < toolArgs.length; i++) {
      const token = toolArgs[i];
      if (token === "-tAc" || token === "-c") {
        sqls.push(toolArgs[++i]);
      } else if (token === "-v" || token === "-h" || token === "-p" || token === "-U" || token === "-d") {
        i += 1; // skip the flag's value
      } else if (token.startsWith("-")) {
        // bare flag (e.g. -tA), no value
      } else {
        db = token; // trailing positional database (last one wins)
      }
    }
    return sqls
      .map((sql) => this.runSqlText(db, sql))
      .filter((out) => out !== "")
      .join("\n");
  }

  private runSqlText(db: string, sql: string): string {
    this.sqlLog.push(sql);

    let m = sql.match(/^SELECT 1 FROM pg_database WHERE datname = '([^']*)';$/);
    if (m) {
      return this.dbs.has(m[1]) ? "1" : "";
    }

    if (sql.includes("shobj_description")) {
      const name = sql.match(/datname = '([^']*)'/)?.[1] ?? "";
      if (!this.dbs.has(name)) {
        return "";
      }
      return this.comments.get(name) ?? "";
    }

    m = sql.match(/datname LIKE '([^']*)' ESCAPE/);
    if (m) {
      const prefix = unescapeLikePrefix(m[1]);
      return Array.from(this.dbs)
        .filter((n) => n.startsWith(prefix))
        .sort()
        .join("\n");
    }

    if (sql.includes("_prisma_migrations")) {
      const state = this.applied.get(db);
      if (state === undefined || state === "missing") {
        throw psqlError('relation "_prisma_migrations" does not exist');
      }
      if (state === "error") {
        throw psqlError("server closed the connection unexpectedly");
      }
      return state.join("\n");
    }

    if (sql.startsWith("SELECT pg_terminate_backend")) {
      return "";
    }

    m = sql.match(/^CREATE DATABASE "([^"]+)" TEMPLATE "([^"]+)";$/);
    if (m) {
      const [, to, from] = m;
      if (!this.dbs.has(from)) {
        throw psqlError(`template database "${from}" does not exist`);
      }
      this.dbs.add(to);
      const src = this.applied.get(from);
      this.applied.set(to, Array.isArray(src) ? [...src] : []);
      // CREATE ... TEMPLATE does not copy the shared (database-level) comment.
      return "";
    }

    m = sql.match(/^CREATE DATABASE "([^"]+)";$/);
    if (m) {
      this.dbs.add(m[1]);
      // A freshly created database has no _prisma_migrations table yet.
      this.applied.set(m[1], "missing");
      return "";
    }

    m = sql.match(/^DROP DATABASE IF EXISTS "([^"]+)" WITH \(FORCE\);$/);
    if (m) {
      this.dbs.delete(m[1]);
      this.applied.delete(m[1]);
      this.comments.delete(m[1]);
      return "";
    }

    m = sql.match(/^COMMENT ON DATABASE "([^"]+)" IS '([\s\S]*)';$/);
    if (m) {
      const [, name, raw] = m;
      if (this.failCommentDbs.has(name)) {
        throw psqlError(`cannot comment on database "${name}"`);
      }
      this.comments.set(name, raw.replace(/''/g, "'"));
      return "";
    }

    throw new Error(`FakeShell: unhandled SQL: ${sql}`);
  }
}

/** Shape an error the way execFileSync surfaces a non-zero psql exit. */
function psqlError(message: string): Error {
  const err = new Error(`psql: error: ${message}`) as Error & { status: number };
  err.status = 1;
  return err;
}
