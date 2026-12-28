/**
 * Vendor self-contained pg_dump / pg_restore for the CURRENT platform+arch into
 * resources/pg/<platform>-<arch>/<major>/{bin,lib} (the major is read from the source
 * `pg_dump --version`; the app picks the bundle matching the server at runtime).
 * It copies a host pg_dump/pg_restore plus every non-system shared library they
 * transitively depend on, makes the bundle relocatable, and verifies both tools
 * run (`--version`) from the vendored location.
 *
 * Per-platform strategy:
 *  - darwin: deps via `otool -L`, install names rewritten to @loader_path, each file
 *    ad-hoc re-signed. Requires the Xcode command line tools (otool /
 *    install_name_tool / codesign).
 *  - linux: deps via `ldd`, rpaths set to $ORIGIN with `patchelf` (must be
 *    installed), glibc/loader/gcc-runtime libs never bundled.
 * On both platforms the verify step asserts every bundled dep resolves from the
 * bundle's lib/, not the build host (the `--version` run alone can't catch a
 * host-linked binary — the build host still has the source install).
 *
 * Bundles are re-vendored in CI at release time; only darwin-arm64 is committed, as a
 * dev seed (see ../resources/pg/README.md). Dev on any other platform+arch needs a
 * one-time `pnpm vendor:pg` per bundled major.
 *
 * Usage (once per platform+arch, per bundled major):
 *   node scripts/vendor-pg-binaries.mjs                                      # from PATH
 *   node scripts/vendor-pg-binaries.mjs --from /opt/homebrew/opt/postgresql@16/bin
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS = ["pg_dump", "pg_restore"];
const PLATFORM_DIR = `${process.platform}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

if (process.platform !== "darwin" && process.platform !== "linux") {
  throw new Error(`unsupported platform ${process.platform} — only darwin and linux bundles are shipped`);
}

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

// --- darwin strategy (otool -L / install_name_tool / codesign) -------------------

/** Dylib references of a Mach-O file (otool -L; first line is the file/id itself). */
function machoDepRefs(file) {
  return sh("otool", ["-L", file])
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" ")[0])
    .filter(Boolean);
}

function machoIsSystem(ref) {
  return ref.startsWith("/usr/lib/") || ref.startsWith("/System/");
}

/** Resolve a dep ref (absolute, @rpath, @loader_path) to a real file on disk. */
function machoResolveRef(ref, ownerDir, searchDirs) {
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

/** Rewrite install names to @loader_path and ad-hoc re-sign every bundled file. */
function machoRelocate({ sources, binDir, libDir, bundledBases }) {
  const rewrite = (file, libPrefix) => {
    for (const ref of machoDepRefs(file)) {
      const base = basename(ref);

      if (!machoIsSystem(ref) && bundledBases.has(base) && ref !== `${libPrefix}${base}`) {
        sh("install_name_tool", ["-change", ref, `${libPrefix}${base}`, file]);
      }
    }

    sh("codesign", ["--force", "--sign", "-", file]);
  };

  for (const base of bundledBases) {
    const file = join(libDir, base);

    sh("install_name_tool", ["-id", `@loader_path/${base}`, file]);
    rewrite(file, "@loader_path/");
  }

  for (const { tool } of sources) {
    rewrite(join(binDir, tool), "@loader_path/../lib/");
  }
}

/**
 * Assert every non-system ref of every bundled file points at the bundle's lib/
 * (via `@loader_path`). The `--version` verify run can't catch a ref that escaped
 * rewriting: on the build host it still resolves against the source install
 * (e.g. homebrew) and only dyld-fails on user machines.
 */
function machoVerifyResolution({ sources, binDir, libDir, bundledBases }) {
  const checks = [
    ...sources.map(({ tool }) => ({ file: join(binDir, tool), libPrefix: "@loader_path/../lib/" })),
    ...[...bundledBases].map((base) => ({ file: join(libDir, base), libPrefix: "@loader_path/" })),
  ];

  for (const { file, libPrefix } of checks) {
    for (const ref of machoDepRefs(file)) {
      const base = basename(ref);
      const inBundle = ref === `${libPrefix}${base}` && bundledBases.has(base) && existsSync(join(libDir, base));

      if (!machoIsSystem(ref) && !inBundle) {
        throw new Error(`${basename(file)}: ${ref} resolves outside the bundle — install-name rewrite failed`);
      }
    }
  }
}

// --- linux strategy (ldd / patchelf) ----------------------------------------------

/** Loader + glibc + gcc-runtime + NSS libs must come from the host, never the bundle. */
const ELF_SYSTEM_PATTERNS = [
  /^linux-vdso/,
  /^ld-linux/,
  /^libc\.so/,
  /^libm\.so/,
  /^libdl\.so/,
  /^libpthread\.so/,
  /^librt\.so/,
  /^libresolv\.so/,
  /^libnsl/,
  /^libutil/,
  /^libgcc_s\.so/,
  /^libstdc\+\+\.so/,
  /^libnss_/,
];

function elfIsSystem(soname) {
  return ELF_SYSTEM_PATTERNS.some((pattern) => pattern.test(soname));
}

/**
 * `soname => /abs/path` pairs from ldd, skipping loader/vdso lines without a "=>".
 * An unresolvable dep (`=> not found`) is a hard error — in the collect pass it means
 * the source install is broken, in the verify pass it means the bundle dropped a dep.
 */
function elfDeps(file) {
  const deps = [];

  for (const line of sh("ldd", [file]).split("\n")) {
    const notFound = line.trim().match(/^(\S+)\s+=>\s+not found/);

    if (notFound) {
      throw new Error(`${basename(file)}: ${notFound[1]} => not found (unresolvable dependency)`);
    }

    const match = line.trim().match(/^(\S+)\s+=>\s+(\/\S+)/);

    if (match) {
      deps.push({ soname: match[1], path: match[2] });
    }
  }

  return deps;
}

/** BFS-copy every non-system transitive dep into lib/ under its referenced soname. */
function elfCollectDeps({ sources, binDir, libDir, bundledBases }) {
  const queue = sources.map(({ tool }) => join(binDir, tool));

  while (queue.length > 0) {
    const file = queue.shift();

    for (const { soname, path } of elfDeps(file)) {
      if (elfIsSystem(soname) || bundledBases.has(soname)) {
        continue;
      }

      bundledBases.add(soname);
      const dest = join(libDir, soname);

      copyFileSync(realpathSync(path), dest);
      chmodSync(dest, 0o755);
      queue.push(dest);
    }
  }
}

/** Point every bundled file's rpath at the bundle's lib dir ($ORIGIN-relative). */
function elfRelocate({ sources, binDir, libDir, bundledBases }) {
  for (const { tool } of sources) {
    sh("patchelf", ["--set-rpath", "$ORIGIN/../lib", join(binDir, tool)]);
  }

  for (const base of bundledBases) {
    sh("patchelf", ["--set-rpath", "$ORIGIN", join(libDir, base)]);
  }
}

/** Assert every non-system dep of every bundled file resolves inside lib/ (not the host). */
function elfVerifyResolution({ sources, binDir, libDir, bundledBases }) {
  const files = [...sources.map(({ tool }) => join(binDir, tool)), ...[...bundledBases].map((base) => join(libDir, base))];
  const libReal = realpathSync(libDir);

  for (const file of files) {
    for (const { soname, path } of elfDeps(file)) {
      if (elfIsSystem(soname)) {
        continue;
      }

      if (realpathSync(dirname(path)) !== libReal) {
        throw new Error(`${basename(file)}: ${soname} resolves outside the bundle (${path}) — rpath rewrite failed`);
      }
    }
  }
}

// ----------------------------------------------------------------------------------

function main() {
  const fromIdx = process.argv.indexOf("--from");
  const fromDir = fromIdx === -1 ? null : process.argv[fromIdx + 1];

  if (fromIdx !== -1 && !fromDir) {
    // A silent fall-through to PATH here would vendor whatever major PATH holds
    // (e.g. when a `$(brew --prefix ...)` substitution comes up empty in CI).
    throw new Error("--from requires a directory argument");
  }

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

  const OUT_ROOT = join(ROOT, "resources", "pg", PLATFORM_DIR, String(major));
  const BIN_DIR = join(OUT_ROOT, "bin");
  const LIB_DIR = join(OUT_ROOT, "lib");

  const fileInfo = sh("file", [sources[0].real]);

  console.log(`vendoring ${PLATFORM_DIR}/${major} from ${sources[0].real}`);
  console.log(`  ${fileInfo.trim()}`);

  rmSync(OUT_ROOT, { recursive: true, force: true });
  mkdirSync(BIN_DIR, { recursive: true });
  mkdirSync(LIB_DIR, { recursive: true });

  for (const { tool, real } of sources) {
    const dest = join(BIN_DIR, tool);

    copyFileSync(real, dest);
    chmodSync(dest, 0o755);
  }

  /** Sonames/basenames of every bundled shared library (filled by the collect pass). */
  const bundledBases = new Set();
  const ctx = { sources, binDir: BIN_DIR, libDir: LIB_DIR, bundledBases };

  if (process.platform === "darwin") {
    // BFS: copy each transitive non-system dylib into lib/ under its REFERENCED
    // basename (so install-name rewrites line up with the ref).
    const searchDirs = new Set(sources.map((s) => dirname(s.real)));
    const queue = sources.map(({ tool, real }) => ({ file: join(BIN_DIR, tool), ownerDir: dirname(real) }));

    while (queue.length > 0) {
      const { file, ownerDir } = queue.shift();

      for (const ref of machoDepRefs(file)) {
        if (machoIsSystem(ref)) {
          continue;
        }

        const base = basename(ref);

        if (bundledBases.has(base)) {
          // Already collected (covers a copied dylib's own id line re-listing itself).
          continue;
        }

        const real = machoResolveRef(ref, ownerDir, [...searchDirs]);

        if (!real) {
          // Mirror ldd's `=> not found` hard error: an unresolvable ref means the
          // source install is broken, and skipping it would ship a bundle that only
          // loads where the missing dylib happens to exist.
          throw new Error(`${basename(file)}: ${ref} could not be resolved from the source install`);
        }

        searchDirs.add(dirname(real));
        bundledBases.add(base);
        const dest = join(LIB_DIR, base);

        copyFileSync(real, dest);
        chmodSync(dest, 0o644);
        queue.push({ file: dest, ownerDir: dirname(real) });
      }
    }

    machoRelocate(ctx);
  } else {
    elfCollectDeps(ctx);
    elfRelocate(ctx);
  }

  // Verify BOTH relocated tools run from their vendored location (their dependency
  // graphs differ, so a load-time hole in one wouldn't surface via the other).
  for (const { tool } of sources) {
    sh(join(BIN_DIR, tool), ["--version"]);
  }

  const version = sh(join(BIN_DIR, "pg_dump"), ["--version"]).trim();

  if (process.platform === "darwin") {
    machoVerifyResolution(ctx);
  } else {
    elfVerifyResolution(ctx);
  }

  writeFileSync(
    join(OUT_ROOT, "manifest.json"),
    `${JSON.stringify(
      {
        major,
        version,
        platform: process.platform,
        arch: process.arch === "arm64" ? "arm64" : "x64",
        source: sources[0].real,
        vendoredAt: new Date().toISOString(),
      },
      null,
      2
    )}\n`
  );

  console.log(`  bundled ${bundledBases.size} shared librar${bundledBases.size === 1 ? "y" : "ies"}`);
  console.log(`  ✓ ${version}`);
  console.log(`done -> ${OUT_ROOT}`);
}

main();
