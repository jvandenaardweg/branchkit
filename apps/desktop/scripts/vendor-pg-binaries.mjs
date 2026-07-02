/**
 * Vendor self-contained pg_dump / pg_restore for the CURRENT macOS arch into
 * resources/pg/<arch>/<major>/{bin,lib} (the major is read from the source
 * `pg_dump --version`; the app picks the bundle matching the server at runtime).
 * It copies a host pg_dump/pg_restore plus every non-system dylib they transitively
 * depend on, rewrites all install names to @loader_path so the bundle is
 * relocatable, ad-hoc re-signs each file, and verifies `pg_dump --version` runs.
 *
 * Usage (once per architecture, per bundled major):
 *   node scripts/vendor-pg-binaries.mjs                                      # from PATH
 *   node scripts/vendor-pg-binaries.mjs --from /opt/homebrew/opt/postgresql@16/bin
 *
 * Requires: a host PostgreSQL client install and the Xcode command line tools
 * (otool / install_name_tool / codesign).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS = ["pg_dump", "pg_restore"];
const ARCH_DIR = process.arch === "arm64" ? "arm64" : "x64";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function sh(cmd, args) {
  return execFileSync(cmd, args, { encoding: "utf8" });
}

function which(tool) {
  try {
    return sh("bash", ["-lc", `command -v ${tool}`]).trim();
  } catch {
    return "";
  }
}

/** Dylib references of a Mach-O file (otool -L; first line is the file/id itself). */
function depRefs(file) {
  return sh("otool", ["-L", file])
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" ")[0])
    .filter(Boolean);
}

function isSystem(ref) {
  return ref.startsWith("/usr/lib/") || ref.startsWith("/System/");
}

/** Resolve a dep ref (absolute, @rpath, @loader_path) to a real file on disk. */
function resolveRef(ref, ownerDir, searchDirs) {
  let candidate = ref;
  if (ref.startsWith("@loader_path/") || ref.startsWith("@executable_path/")) {
    candidate = join(ownerDir, ref.replace(/^@(loader|executable)_path\//, ""));
  } else if (ref.startsWith("@rpath/")) {
    const name = ref.slice("@rpath/".length);
    for (const dir of searchDirs) {
      if (existsSync(join(dir, name))) {
        return realpathSync(join(dir, name));
      }
    }
    return null;
  }
  if (existsSync(candidate)) {
    return realpathSync(candidate);
  }
  for (const dir of searchDirs) {
    if (existsSync(join(dir, basename(ref)))) {
      return realpathSync(join(dir, basename(ref)));
    }
  }
  return null;
}

function main() {
  const fromIdx = process.argv.indexOf("--from");
  const fromDir = fromIdx === -1 ? null : process.argv[fromIdx + 1];

  const sources = TOOLS.map((tool) => {
    const found = fromDir ? join(fromDir, tool) : which(tool);
    if (!found || !existsSync(found)) {
      throw new Error(
        fromDir
          ? `${tool} not found in ${fromDir}`
          : `${tool} not found on PATH — install a PostgreSQL client (e.g. \`brew install libpq\`) first.`
      );
    }
    return { tool, real: realpathSync(found) };
  });

  // The bundle is keyed by the source's major so the app can match it to the server.
  const versionOut = sh(sources[0].real, ["--version"]).trim();
  const major = Number(versionOut.match(/\(PostgreSQL\) (\d+)/)?.[1]);
  if (!Number.isInteger(major)) {
    throw new Error(`could not parse a Postgres major from: "${versionOut}"`);
  }
  const OUT_ROOT = join(ROOT, "resources", "pg", ARCH_DIR, String(major));
  const BIN_DIR = join(OUT_ROOT, "bin");
  const LIB_DIR = join(OUT_ROOT, "lib");

  const arch = sh("file", [sources[0].real]);
  console.log(`vendoring ${ARCH_DIR}/${major} from ${sources[0].real}`);
  console.log(`  ${arch.trim()}`);

  rmSync(OUT_ROOT, { recursive: true, force: true });
  mkdirSync(BIN_DIR, { recursive: true });
  mkdirSync(LIB_DIR, { recursive: true });

  // Search dirs for @rpath resolution: the source binaries' + discovered libs' dirs.
  const searchDirs = new Set(sources.map((s) => dirname(s.real)));

  // BFS: copy each tool into bin/, each transitive non-system dylib into lib/ under
  // its REFERENCED basename (so install-name rewrites line up with the ref).
  const bundledBases = new Set();
  const queue = [];

  for (const { tool, real } of sources) {
    const dest = join(BIN_DIR, tool);
    copyFileSync(real, dest);
    chmodSync(dest, 0o755);
    queue.push({ file: dest, ownerDir: dirname(real) });
  }

  while (queue.length > 0) {
    const { file, ownerDir } = queue.shift();
    for (const ref of depRefs(file)) {
      if (isSystem(ref)) {
        continue;
      }
      const base = basename(ref);
      const real = resolveRef(ref, ownerDir, [...searchDirs]);
      if (!real) {
        // A dylib's own id line or an already-relocated ref; skip if unresolved.
        continue;
      }
      searchDirs.add(dirname(real));
      if (bundledBases.has(base)) {
        continue;
      }
      bundledBases.add(base);
      const dest = join(LIB_DIR, base);
      copyFileSync(real, dest);
      chmodSync(dest, 0o644);
      queue.push({ file: dest, ownerDir: dirname(real) });
    }
  }

  // Rewrite install names to @loader_path and ad-hoc re-sign.
  const rewrite = (file, libPrefix) => {
    for (const ref of depRefs(file)) {
      const base = basename(ref);
      if (!isSystem(ref) && bundledBases.has(base) && ref !== `${libPrefix}${base}`) {
        sh("install_name_tool", ["-change", ref, `${libPrefix}${base}`, file]);
      }
    }
    sh("codesign", ["--force", "--sign", "-", file]);
  };

  for (const base of bundledBases) {
    const file = join(LIB_DIR, base);
    sh("install_name_tool", ["-id", `@loader_path/${base}`, file]);
    rewrite(file, "@loader_path/");
  }
  for (const { tool } of sources) {
    rewrite(join(BIN_DIR, tool), "@loader_path/../lib/");
  }

  // Verify the relocated pg_dump runs from its vendored location.
  const version = sh(join(BIN_DIR, "pg_dump"), ["--version"]).trim();
  console.log(`  bundled ${bundledBases.size} dylib(s)`);
  console.log(`  ✓ ${version}`);
  console.log(`done -> ${OUT_ROOT}`);
}

main();
