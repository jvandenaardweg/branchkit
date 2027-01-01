// The shop of apps/www/CLAUDE.md on this computer for a moment: its repo in a home folder of its own, its dev database in a
// Postgres in Docker, and a worktree with a database for each branch. So nothing of yours can be in a picture.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const BRANCHES = ["add-sale", "fix-tax", "new-cart"];
/** The first one that is free, so that the port in the pictures is nearly always the same. */
const PORTS = [54_320, 54_321, 54_322, 54_323, 54_324];

const quiet = (file, args) => execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const which = (name) => quiet("which", [name]).trim();

function startPostgres(name) {
  try {
    quiet("docker", ["info"]);
  } catch (error) {
    throw new Error("Docker isn't running. In a cloud session, start it with: (dockerd >/tmp/dockerd.log 2>&1 &)", { cause: error });
  }

  for (const port of PORTS) {
    try {
      // On the same port inside, for the programs in there that get an address from the CLI.
      const server = `postgres:18-alpine -c port=${port}`;

      quiet("docker", `run -d --rm --name ${name} -p 127.0.0.1:${port}:${port} -e POSTGRES_PASSWORD=postgres ${server}`.split(" "));

      return port;
    } catch (error) {
      if (!/already allocated|already in use|address in use/.test(error.stderr)) {
        throw error;
      }
    }
  }

  throw new Error(`The ports ${PORTS.join(", ")} are all taken`);
}

/** Open the shop, until this script ends, with the CLI of the checkout `root`. Returns the folder of each branch, and how to run a line in one. */
export async function openShop(root) {
  const temp = realpathSync(mkdtempSync("/tmp/branchkit-picture-"));
  const [bin, home] = [join(temp, "bin"), join(temp, "home")];
  const container = `branchkit-picture-${process.pid}`;

  const env = {
    ...(process.env.DOCKER_HOST && { DOCKER_HOST: process.env.DOCKER_HOST }),
    BRANCHKIT_NO_UPDATE_CHECK: "1",
    COLORTERM: "truecolor",
    GIT_CONFIG_NOSYSTEM: "1",
    HOME: home,
    LANG: "en_US.UTF-8",
    PATH: `${bin}:/usr/bin:/bin`,
    TERM: "xterm-256color",
  };

  const folderOf = (branch) => join(home, "code", branch === "main" ? "shop" : `shop-${branch}`);
  const run = (branch, line) => execFileSync("bash", ["-c", line], { cwd: folderOf(branch), encoding: "utf8", env, stdio: "pipe" });

  process.once("exit", () => {
    rmSync(temp, { force: true, recursive: true });

    try {
      quiet("docker", ["rm", "-fv", container]);
    } catch {
      // It was never started.
    }
  });

  const program = (name, line) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
  };

  const port = startPostgres(container);

  mkdirSync(bin);

  // Not your whole PATH: your user name is in it.
  for (const name of ["git", "python3"]) {
    symlinkSync(which(name), join(bin, name));
  }

  mkdirSync(folderOf("main"), { recursive: true });

  const cli = join(root, "apps/cli");
  const outfile = join(temp, "branchkit.cjs");

  quiet(join(cli, "node_modules/.bin/esbuild"), [
    join(cli, "src/index.ts"),
    "--bundle",
    "--platform=node",
    "--format=cjs",
    "--external:pg-native",
    "--log-level=error",
    `--define:import.meta.dirname=${JSON.stringify(join(cli, "src"))}`,
    `--outfile=${outfile}`,
  ]);

  program("branchkit", `exec "${process.execPath}" "${outfile}" "$@"`);
  // With your own home folder, because that says where your Docker is.
  const inside = `HOME='${process.env.HOME}' exec "${which("docker")}" exec -i -e PGPASSWORD=postgres ${container}`;

  program("sql", `${inside} psql -h 127.0.0.1 -p ${port} -U postgres -v ON_ERROR_STOP=1 -qc "$2" "$1"`);
  // The same version on every computer. The CLI that people install has its own too.
  program("pg_dump", `${inside} pg_dump "$@"`);
  program("pg_restore", `${inside} pg_restore "$@"`);

  // Over TCP, because the server that only sets up the database listens on the socket alone.
  for (let tries = 0; ; tries++) {
    try {
      run("main", "sql postgres 'create database shop_dev'");
      break;
    } catch (error) {
      if (tries === 100) {
        throw error;
      }

      await sleep(200);
    }
  }

  run(
    "main",
    `set -e
    sql shop_dev "create table products (id int primary key, name text not null, price numeric(10,2) not null);
      insert into products values (1, 'Pencil', 1.50), (2, 'Notebook', 15.00), (3, 'Stapler', 8.00), (4, 'Tape', 2.00)"
    git config --global user.name Shop
    git config --global user.email shop@example.com
    git init -q -b main
    echo 'DATABASE_URL=postgresql://postgres:postgres@localhost:${port}/shop_dev' >.env
    echo .env >.gitignore
    git add .
    git commit -qm 'start the shop'
    branchkit init --yes`
  );

  for (const branch of BRANCHES) {
    run("main", `git worktree add -q -b ${branch} ../shop-${branch} && cp .env ../shop-${branch}/`);
    run(branch, "branchkit new");
  }

  run("add-sale", `sql shop_dev_add_sale "update products set price = 12 where id = 2; update products set price = 6 where id = 3"`);
  run("fix-tax", `sql shop_dev_fix_tax "alter table products rename price to net_price"`);

  return { env, folderOf, run };
}
