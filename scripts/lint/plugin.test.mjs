/** `node --test scripts/lint/plugin.test.mjs`, in the `check` job of CI: a rule that stops finding anything fails nothing else. */
import { describe, it } from "node:test";

import { RuleTester } from "oxlint/plugins-dev";

import plugin from "./plugin.mjs";

RuleTester.describe = (name, fn) => void describe(name, fn);
RuleTester.it = (name, fn) => void it(name, fn);

/** For each rule: the code that it finds, and the code that it leaves alone. */
const CASES = {
  "abort-only-in-helper": {
    found: ['signal?.addEventListener("abort", stop);'],
    fine: ["onAbort(signal, stop);", 'button.addEventListener("click", stop, { signal });'],
  },
  "database-change-only-in-core": {
    found: ['client.query(`DROP DATABASE "${name}"`);', 'client.query("CREATE DATABASE shop");'],
    fine: ['say("branchkit does not run DROP DATABASE");', "client.query(`DROP TABLE x`);"],
  },
  "git-needs-separator": {
    found: ['execGit(["-C", repo, "branch", name]);', 'askGit(["rev-parse", refOf(name)]);'],
    fine: ['execGit(["-C", repo, "branch", "--", name]);', 'execGit(["rev-parse", "--end-of-options", name]);'],
  },
  "no-error-as-empty": {
    found: [
      "const list = await read().catch(() => []);",
      "const byName = await read().catch(() => new Map());",
      "function list() { try { return read(); } catch { return [] as Row[]; } }",
    ],
    fine: [
      "const list = await read().catch(() => null);",
      "function list() { try { return read(); } catch (error) { if (isMissing(error)) { return []; } throw error; } }",
      "function list() { if (!isThere) { return []; } return read(); }",
    ],
  },
  "no-json-cast": {
    found: ["const saved = JSON.parse(text) as Settings;", "const saved = JSON.parse(await read()) as Partial<Settings>;"],
    fine: ["const saved = JSON.parse(text) as unknown;", "const saved: unknown = JSON.parse(text);"],
  },
  "no-parallel-queries": {
    found: ['await Promise.all([client.query("SELECT 1"), client.query("SELECT 2")]);'],
    fine: ['await Promise.all([base.query("SELECT 1"), branch.query("SELECT 1")]);'],
  },
  "no-plain-error": {
    found: ['throw new Error("no such branch");'],
    fine: ['throw new RefusalError("no such branch", { code: "NOT_FOUND" });'],
  },
  "no-quoted-value-in-sql": {
    found: ["client.query(`SELECT 1 FROM t WHERE name = '${name}'`);"],
    fine: [
      "client.query(`SELECT 1 FROM t WHERE name = ${quoteLiteral(name)}`);",
      "say(`no branch '${name}'`);",
      "const sql = `SELECT '${ROLE}'`;",
    ],
  },
  "pg-client-only-in-helper": {
    found: ["const client = new Client(config);", "const pool = new pg.Pool(config);"],
    fine: ["const client = newClient(config);"],
  },
  "program-needs-limit": {
    found: [
      'spawnSync("node", ["--version"], { encoding: "utf8" });',
      'execFile("git", ["status"], done);',
      'spawn("sh", ["-c", command], { cwd });',
    ],
    fine: ['spawnSync("node", ["--version"], { timeout: 1000 });', 'spawn("sh", ["-c", command], { cwd, detached: true });'],
  },
  "spawn-needs-error-listener": {
    found: [
      'function run() { spawn("sh", []); }',
      'function run() { const child = spawn("sh", [], { stdio: "ignore" }); child.on("close", done); }',
      // The program is listened to, and what we write to it isn't.
      'function run() { const child = spawn("sh", [], { stdio: ["pipe", 1, 2] }); child.on("error", fail); child.stdin.end(text); }',
    ],
    fine: [
      'function run() { const child = spawn("sh", [], { stdio: "ignore" }); child.on("error", fail); }',
      'function run() { const child = spawn("sh", []); child.on("error", fail); child.stdin.on("error", fail); }',
      'function run() { const child = spawn("sh", [], { stdio: "ignore" }); return once(child, "close"); }',
    ],
  },
  "stdout-only-in-io": {
    found: ['process.stdout.write("done");', 'console.log("done");', 'spawn("npm", ["i"], { stdio: "inherit" });'],
    fine: ['io.out("done");', 'console.error("failed");', 'spawn("npm", ["i"], { stdio: ["ignore", 2, "inherit"] });'],
  },
};

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

for (const [name, rule] of Object.entries(plugin.rules)) {
  const { fine, found } = CASES[name];

  tester.run(name, rule, { invalid: found.map((code) => ({ code, errors: 1 })), valid: fine });
}
