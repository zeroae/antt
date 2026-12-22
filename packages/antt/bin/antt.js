#!/usr/bin/env node
// The launcher of @zeroae/antt. It runs the antt executable of the platform's package
// and adds three commands of its own: `antt home`, `antt init` and `antt mcp` (mcp.js).
"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const HOME = path.resolve(__dirname, "..");
const PLATFORMS = Object.keys(require("../package.json").optionalDependencies || {})
  .map((name) => name.replace("@zeroae/antt-", ""));

function fail(message) {
  process.stderr.write(`antt: ${message}\n`);
  process.exit(2);
}

function binary() {
  if (process.env.ANTT_BINARY) return process.env.ANTT_BINARY;
  const platform = `${process.platform}-${process.arch}`;
  try {
    return require.resolve(`@zeroae/antt-${platform}/bin/antt`);
  } catch {
    fail(
      `no antt executable for ${platform}. This package has one for: ${PLATFORMS.join(", ") || "none"}.\n` +
        "If yours is listed, install again without --no-optional or --omit=optional.\n" +
        "Otherwise build antt from https://github.com/anthropics/rattle (folder antt, " +
        "`cargo build --release -p antt`) and set ANTT_BINARY to the executable.",
    );
  }
}

const PLACES = { lib: "lib", docs: "docs", native: path.join("lib", "native") };

function home(args) {
  if (args.length === 0) return console.log(HOME);
  if (args.length === 1 && Object.hasOwn(PLACES, args[0])) return console.log(path.join(HOME, PLACES[args[0]]));
  fail(
    "usage: antt home [lib|docs|native]\n" +
      "Prints the folder of this package, which holds AnTT's lib/ and docs/, or one folder in it.",
  );
}

const PROJECT_FILE = "antt-project.json";
const LINK = ".antt/lib";
const PKG_LINK = ".antt/pkg";
const VALID_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// The path a project file names a library folder by, the same on every machine: a relative path
// when the target is installed inside the project, else a link in `.antt/` that this launcher makes.
function mountPath(projectDir, target, fallbackLink) {
  const relative = path.relative(projectDir, target);
  const inside = !relative.startsWith("..") && !path.isAbsolute(relative);
  return inside ? relative.split(path.sep).join("/") : fallbackLink;
}

function libraryPath(projectDir) {
  return mountPath(projectDir, path.join(HOME, "lib"), LINK);
}

// Discovers npm packages declaring AnTT libraries under `package.json#antt.libraries`,
// walking `node_modules` upward from `projectDir` and then the `node_modules` containing
// this package (global installs and `npx -p @zeroae/antt -p <pkg>`). Nearest wins.
function discoverPackages(projectDir) {
  const found = new Map();
  const scanned = new Set();

  function scanDir(dir, nmRoot) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.name.startsWith("@")) {
        if (dir === nmRoot) scanDir(full, nmRoot);
        continue;
      }
      let manifest;
      try {
        manifest = JSON.parse(fs.readFileSync(path.join(full, "package.json"), "utf8"));
      } catch {
        continue;
      }
      const meta = manifest && typeof manifest.antt === "object" ? manifest.antt : null;
      if (!meta || (meta.format !== undefined && meta.format !== 1)) continue;
      const libs = meta.libraries;
      if (!libs || typeof libs !== "object" || Array.isArray(libs)) continue;
      for (const [name, rel] of Object.entries(libs)) {
        if (!VALID_NAME.test(name) || name === "std" || name === "native" || typeof rel !== "string" || found.has(name)) continue;
        const target = path.resolve(full, rel);
        const within = path.relative(full, target);
        if (within.startsWith("..") || path.isAbsolute(within)) continue;
        if (!fs.existsSync(path.join(target, PROJECT_FILE))) continue;
        found.set(name, { target, nodeModules: nmRoot });
      }
    }
  }

  function scanNodeModules(nm) {
    let real;
    try {
      real = fs.realpathSync(nm);
    } catch {
      return;
    }
    if (scanned.has(real)) return;
    scanned.add(real);
    scanDir(nm, nm);
  }

  for (let dir = path.resolve(projectDir); ; dir = path.dirname(dir)) {
    scanNodeModules(path.join(dir, "node_modules"));
    if (dir === path.dirname(dir)) break;
  }
  const ownParent = path.dirname(HOME);
  const ownNm = path.basename(ownParent).startsWith("@") ? path.dirname(ownParent) : ownParent;
  if (path.basename(ownNm) === "node_modules") scanNodeModules(ownNm);
  return found;
}

// Ensures `<projectDir>/.antt` is a real gitignored folder and returns it, or undefined if not safe.
function ensureDotAntt(projectDir) {
  const folder = path.join(projectDir, ".antt");
  fs.mkdirSync(folder, { recursive: true });
  if (!fs.lstatSync(folder).isDirectory()) return undefined;
  const ignore = path.join(folder, ".gitignore");
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n");
  return folder;
}

// Atomically points `link` at `target`, leaving any existing non-symlink alone.
function replaceSymlink(link, target) {
  const there = fs.lstatSync(link, { throwIfNoEntry: false });
  if (there && !there.isSymbolicLink()) return;
  if (there && fs.readlinkSync(link) === target) return;
  // Made aside and renamed, so that a command running beside this one never finds it missing.
  const aside = `${link}.${process.pid}`;
  fs.symlinkSync(target, aside, "junction");
  fs.renameSync(aside, link);
}

// Points <projectDir>/.antt/lib at `target` (defaulting to this package's library). Leaves
// anything there that is not a link of ours: a real folder at .antt/lib, or a .antt that is itself a link.
function makeLink(projectDir, target = path.join(HOME, "lib")) {
  const link = path.join(projectDir, LINK);
  try {
    if (!ensureDotAntt(projectDir)) return;
    replaceSymlink(link, target);
  } catch (error) {
    process.stderr.write(`antt: could not link the library at ${link}: ${error.message}\n`);
  }
}

// Points <projectDir>/.antt/pkg/<name> at `target`. Leaves any non-symlink folder/file alone.
function makePkgLink(projectDir, name, target) {
  const pkgDir = path.join(projectDir, PKG_LINK);
  const link = path.join(pkgDir, name);
  try {
    if (!ensureDotAntt(projectDir)) return;
    fs.mkdirSync(pkgDir, { recursive: true });
    if (!fs.lstatSync(pkgDir).isDirectory()) return;
    replaceSymlink(link, target);
  } catch (error) {
    process.stderr.write(`antt: could not link package ${name} at ${link}: ${error.message}\n`);
  }
}

// If a mount path targets `.antt/pkg/<name>` (or a subfolder of it), returns `<name>`, else undefined.
function pkgNameOf(mount) {
  if (!mount.startsWith(`${PKG_LINK}/`)) return undefined;
  const name = mount.slice(`${PKG_LINK}/`.length).split("/")[0];
  return VALID_NAME.test(name) ? name : undefined;
}

// Returns the sibling `@zeroae/antt/lib` beside a package inside a `node_modules` tree when present,
// so `.antt/lib` and a peer-dependent package's `../antt/lib` resolve to the same canonical folder.
function siblingStdLib(nmRoot) {
  const candidate = path.join(nmRoot, "@zeroae", "antt", "lib");
  return fs.existsSync(path.join(candidate, PROJECT_FILE)) ? candidate : undefined;
}

// If `dir` lies inside a `node_modules` directory, returns that `node_modules` root.
function nodeModulesOf(dir) {
  for (let cur = path.resolve(dir); ; cur = path.dirname(cur)) {
    if (path.basename(cur) === "node_modules") return cur;
    if (cur === path.dirname(cur)) return undefined;
  }
}

// Makes the links of the project in `dir` if its file mounts any, and of the projects it mounts,
// keeping one consistent `std` target across the whole mount graph of a check session.
function linkProject(dir, seen, inheritedLibTarget) {
  if (seen.has(dir)) return;
  seen.add(dir);
  let mounts;
  try {
    mounts = Object.values(JSON.parse(fs.readFileSync(path.join(dir, PROJECT_FILE), "utf8")).mounts || {});
  } catch {
    return; // no project file, or one that antt itself will report
  }
  const own = (mount) => mount === LINK || mount.startsWith(`${LINK}/`);
  const paths = mounts.filter((mount) => typeof mount === "string");
  const pkgNames = [...new Set(paths.map(pkgNameOf).filter(Boolean))];
  let libTarget = inheritedLibTarget || path.join(HOME, "lib");
  if (pkgNames.length > 0) {
    const discovered = discoverPackages(dir);
    for (const name of pkgNames) {
      const info = discovered.get(name);
      if (!info) continue;
      makePkgLink(dir, name, info.target);
      const sibling = siblingStdLib(info.nodeModules);
      if (sibling) libTarget = sibling;
    }
  }
  for (const mount of paths) {
    if (own(mount) || pkgNameOf(mount)) continue;
    const nm = nodeModulesOf(path.resolve(dir, mount));
    if (nm) {
      const sibling = siblingStdLib(nm);
      if (sibling) libTarget = sibling;
    }
  }
  if (paths.some(own)) makeLink(dir, libTarget);
  for (const mount of paths) if (!own(mount)) linkProject(path.resolve(dir, mount), seen, libTarget);
}

// The nearest folder with a project file, from `start` upward.
function projectAbove(start) {
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, PROJECT_FILE))) return dir;
    if (dir === path.dirname(dir)) return undefined;
  }
}

// The folders with a project file below `top`, nearest first. It stops after half a
// second, so that a language server started in a very large folder still starts soon.
function projectsBelow(top) {
  const found = [];
  const folders = [top];
  const end = Date.now() + 500;
  for (let i = 0; i < folders.length && Date.now() < end; i++) {
    let entries;
    try {
      entries = fs.readdirSync(folders[i], { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === PROJECT_FILE) found.push(folders[i]);
      else if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") {
        folders.push(path.join(folders[i], entry.name));
      }
    }
  }
  return found;
}

// Makes the links that a command will need: for the project of the current folder and of each
// path it names. A language server is told its files later, so it gets every project below it.
function makeLinks(args) {
  const starts = [process.cwd(), ...args.filter((arg) => !arg.startsWith("-")).map((arg) => path.resolve(arg))];
  const projects = starts.map(projectAbove).filter(Boolean);
  if (args[0] === "lsp") projects.push(...projectsBelow(process.cwd()));
  const seen = new Set();
  for (const dir of projects) linkProject(dir, seen);
}

function isManagedPkgMount(mount, libName) {
  if (typeof mount !== "string") return false;
  return (
    mount === `${PKG_LINK}/${libName}` ||
    mount.startsWith("node_modules/") ||
    mount.includes("/node_modules/")
  );
}

function init(args) {
  const usage =
    "usage: antt init [NAME]\n" +
    "In the current folder, writes antt-project.json with the bundled library mounted as `std`\n" +
    "and `native` (plus any installed npm AnTT libraries), and an empty src/Lib.antt. NAME is\n" +
    "the library's name; the default is the folder's name. If the project file exists, its `std`,\n" +
    "`native` and discovered package mounts are updated while keeping other mounts intact.";
  if (args.length > 1 || (args[0] || "").startsWith("-")) fail(usage);
  const dir = process.cwd();
  const file = path.join(dir, PROJECT_FILE);
  const library = libraryPath(dir);
  const discovered = discoverPackages(dir);
  const baseMounts = { std: library, native: `${library}/native` };

  function linkDiscovered(mounts, projectName) {
    let libTarget = path.join(HOME, "lib");
    for (const [libName, info] of discovered) {
      if (libName === projectName) continue;
      const mount = mounts[libName];
      if (mount === `${PKG_LINK}/${libName}`) makePkgLink(dir, libName, info.target);
      if (mount === `${PKG_LINK}/${libName}` || mount === mountPath(dir, info.target, `${PKG_LINK}/${libName}`)) {
        const sibling = siblingStdLib(info.nodeModules);
        if (sibling) libTarget = sibling;
      }
    }
    if (library === LINK) makeLink(dir, libTarget);
  }

  if (fs.existsSync(file)) {
    let project;
    try {
      project = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      fail(`antt-project.json is not JSON, so it is left as it is: ${error.message}`);
    }
    if (args[0] && args[0] !== project.name) {
      fail(`antt-project.json already names the library ${JSON.stringify(project.name)}; run \`antt init\` without a name`);
    }
    const current = project.mounts || {};
    const nextMounts = { ...current, ...baseMounts };
    for (const [libName, info] of discovered) {
      if (libName === project.name) continue;
      const existing = current[libName];
      if (existing === undefined || isManagedPkgMount(existing, libName)) {
        nextMounts[libName] = mountPath(dir, info.target, `${PKG_LINK}/${libName}`);
      }
    }
    linkDiscovered(nextMounts, project.name);
    if (JSON.stringify(nextMounts) === JSON.stringify(current)) {
      return console.log("antt-project.json: its mounts are right already");
    }
    project.mounts = nextMounts;
    fs.writeFileSync(file, JSON.stringify(project, null, 2) + "\n");
    const extra = [...discovered.keys()].filter((k) => k !== project.name && nextMounts[k] !== current[k]);
    if (extra.length > 0) {
      return console.log(`antt-project.json: std and native now point at ${baseMounts.std}; mounted ${extra.join(", ")}`);
    }
    return console.log(`antt-project.json: std and native now point at ${baseMounts.std}`);
  }

  const name = args[0] || path.basename(dir).replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=[0-9])/, "_");
  if (!VALID_NAME.test(name)) fail(`${JSON.stringify(name)} is no library name: use letters, digits and _`);
  const mounts = { ...baseMounts };
  const added = [];
  for (const [libName, info] of discovered) {
    if (libName === name) continue;
    mounts[libName] = mountPath(dir, info.target, `${PKG_LINK}/${libName}`);
    added.push(libName);
  }
  linkDiscovered(mounts, name);
  fs.writeFileSync(file, JSON.stringify({ name, mounts, "native-extensions": ["nat"] }, null, 2) + "\n");
  const root = path.join(dir, "src", "Lib.antt");
  if (!fs.existsSync(root)) {
    fs.mkdirSync(path.dirname(root), { recursive: true });
    fs.writeFileSync(root, "");
  }
  const extraNote = added.length > 0 ? ` Mounted packages: ${added.join(", ")}.` : "";
  console.log(
    `Library ${name}: antt-project.json and src/Lib.antt.${extraNote}\n` +
      `A file src/Foo.antt is the module ${name}.Foo once src/Lib.antt has the line \`pub mod Foo\`.\n` +
      "Check with: antt check src",
  );
}

function mcp(args) {
  if (args.length > 0) {
    fail(
      "usage: antt mcp\n" +
        "Serves AnTT's language server to MCP clients on standard input and output, as the tools\n" +
        "diagnostics, hover and definition.",
    );
  }
  const executable = binary();
  makeLinks(["lsp"]);
  require("./mcp.js").serve({
    executable,
    version: require("../package.json").version,
    // A file may lie outside the working directory, or in a project that came after the start.
    link(file) {
      const dir = projectAbove(path.dirname(file));
      if (dir) linkProject(dir, new Set());
    },
  });
}

function run(args) {
  const executable = binary();
  makeLinks(args);
  const child = spawn(executable, args, { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("error", (error) => fail(`could not start ${executable}: ${error.message}`));
  child.on("exit", (code, signal) => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
    } else {
      if (code === 0 && (args.length === 0 || (args.length === 1 && ["help", "--help", "-h"].includes(args[0])))) {
        process.stdout.write(
          "added by the package @zeroae/antt: antt init [NAME] (start a project on the bundled library) | antt home [lib|docs|native] (where the bundled library and docs are) | antt mcp (the language server, as tools for MCP clients)\n",
        );
      }
      process.exit(code ?? 1);
    }
  });
}

const [command, ...rest] = process.argv.slice(2);
if (command === "home") home(rest);
else if (command === "init") init(rest);
else if (command === "mcp") mcp(rest);
else run(process.argv.slice(2));
