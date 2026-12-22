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
const PACKAGE_LIBRARY = /^[A-Za-z_][A-Za-z0-9_-]*$/; // a name in `antt.libraries`, which may have a hyphen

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
        if (!PACKAGE_LIBRARY.test(name) || name === "std" || name === "native" || typeof rel !== "string" || found.has(name)) continue;
        const target = path.resolve(full, rel);
        const within = path.relative(full, target);
        if (within.startsWith("..") || path.isAbsolute(within)) continue;
        if (!fs.existsSync(path.join(target, PROJECT_FILE))) continue;
        found.set(name, target);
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

const isRealFolder = (file) => Boolean(fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory());

// Makes `folder` with a .gitignore for all it holds. False if something else is in its place.
function ensureIgnoredFolder(folder) {
  fs.mkdirSync(folder, { recursive: true });
  if (!isRealFolder(folder)) return false;
  const ignore = path.join(folder, ".gitignore");
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n");
  return true;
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

// Points `<projectDir>/<link>`, which is .antt/lib or .antt/pkg/<name>, at `target`. Leaves anything
// there that is not a link of ours: a real folder in its place, or a .antt that is itself a link.
function makeLink(projectDir, link, target) {
  const file = path.join(projectDir, link);
  try {
    if (isRealFolder(file) || fs.lstatSync(path.join(projectDir, ".antt"), { throwIfNoEntry: false })?.isSymbolicLink()) return;
    // A library that someone keeps at .antt/lib is theirs to commit, so only .antt/pkg is ignored then.
    const ignored = isRealFolder(path.join(projectDir, LINK)) ? PKG_LINK : ".antt";
    if (!ensureIgnoredFolder(path.join(projectDir, ignored))) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (isRealFolder(path.dirname(file))) replaceSymlink(file, target);
  } catch (error) {
    process.stderr.write(`antt: could not make the link ${file}: ${error.message}\n`);
  }
}

function realPath(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return undefined;
  }
}

const inNodeModules = (dir) => dir.split(path.sep).includes("node_modules");

// Reads projects and what they mount, and writes nothing. A folder is known by its real path, as
// antt knows it, so one that is reached by two ways, or through a cycle, is read once.
class MountGraph {
  #projects = new Map();
  #packages = new Map();

  // What the project file in `dir` asks for: whether it mounts the link .antt/lib, the packages it
  // mounts under .antt/pkg (undefined: not installed), and the folders of the other projects that it mounts.
  #project(dir) {
    if (this.#projects.has(dir)) return this.#projects.get(dir);
    const project = { dir, isStd: false, linksLib: false, packages: new Map(), mounted: [] };
    this.#projects.set(dir, project);
    let json;
    try {
      json = JSON.parse(fs.readFileSync(path.join(dir, PROJECT_FILE), "utf8"));
    } catch {
      return project; // no project file, or one that antt itself will report
    }
    project.isStd = json?.name === "std" && fs.existsSync(path.join(dir, "native", PROJECT_FILE));
    const mounts = Object.values(json?.mounts || {}).filter((mount) => typeof mount === "string");
    for (const mount of mounts) this.#addMount(project, mount);
    return project;
  }

  // A path may lead through a link of another project too, as in "../other/.antt/lib". It then counts as
  // that link, since where the link leads now, if it is there at all, is from an earlier command.
  #addMount(project, mount) {
    let folder = path.resolve(project.dir, mount);
    const [, owner, link, name, below] = /^(.*?)\/(\.antt\/(?:lib|pkg\/([^/]+)))(?:\/(.*))?$/.exec(folder) || [];
    const ownerDir = link && !isRealFolder(path.join(owner, link)) && realPath(owner);
    if (ownerDir) {
      const linking = this.#project(ownerDir);
      if (linking !== project) project.mounted.push(ownerDir);
      if (link === LINK) {
        linking.linksLib = true;
        return;
      }
      if (!this.#packages.has(ownerDir)) this.#packages.set(ownerDir, discoverPackages(ownerDir));
      const target = this.#packages.get(ownerDir).get(name);
      linking.packages.set(name, target);
      if (target) folder = path.join(target, below || "");
    }
    const real = realPath(folder);
    if (real) project.mounted.push(real);
  }

  // The project in `dir` and all that it reaches through mounts, nearest first.
  reach(dir) {
    const start = realPath(dir);
    const seen = new Set(start ? [start] : []);
    for (const at of seen) for (const next of this.#project(at).mounted) seen.add(next);
    return [...seen].map((at) => this.#project(at));
  }
}

const needsLinks = (project) => project.linksLib || project.packages.size > 0;

// The library that some of `projects` mount by a path of their own, not by the link .antt/lib.
// antt refuses two libraries named `std` in one check, so the links have to lead to this one.
// More than one is a conflict that no link can mend.
const mountedStds = (projects) => projects.filter((project) => project.isStd).map((project) => project.dir);

// Makes the links of the projects in `dirs` and of all that those mount. Projects that share one
// with a link .antt/lib have to agree on where it leads, so they are linked as one group.
// If they can't, because each brings a library of its own, the first of `dirs` has its way.
function linkProjects(dirs) {
  const graph = new MountGraph();
  let groups = [];
  for (const dir of dirs) {
    const reached = new Set(graph.reach(dir));
    const shares = (group) => [...group].some((project) => project.linksLib && reached.has(project));
    const joined = groups.filter(shares);
    groups = groups.filter((group) => !joined.includes(group));
    groups.push(new Set([...joined, reached].flatMap((group) => [...group])));
  }
  for (const group of groups) {
    const library = mountedStds([...group])[0] || path.join(HOME, "lib");
    for (const project of group) {
      if (inNodeModules(project.dir)) continue; // an installed package is never written to
      if (project.linksLib) makeLink(project.dir, LINK, library);
      for (const [name, target] of project.packages) if (target) makeLink(project.dir, `${PKG_LINK}/${name}`, target);
    }
  }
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
  // The path that is checked comes last on the command line, and its project has the first say.
  const starts = [...args.filter((arg) => !arg.startsWith("-")).map((arg) => path.resolve(arg)).reverse(), process.cwd()];
  const projects = starts.map(projectAbove).filter(Boolean);
  if (args[0] === "lsp") projects.push(...projectsBelow(process.cwd()));
  linkProjects(projects);
  return projects;
}

// Whether `init` may set the mount of a package's library: there is none, it is our link, or it
// names an installed package that is gone. Any other path is someone's own choice.
function mayMountPackage(dir, mounts, name) {
  const mount = mounts[name];
  if (mount === undefined || mount === `${PKG_LINK}/${name}`) return true;
  return typeof mount === "string" && mount.startsWith("node_modules/") && !fs.existsSync(path.join(dir, mount, PROJECT_FILE));
}

// The mounts that `init` gives the library `name` in `dir`: those it has, `std` and `native`, and
// the installed packages' libraries. A package that would make every check fail is left out, with a word why.
function initMounts(dir, name, current) {
  const graph = new MountGraph();
  const library = libraryPath(dir);
  const mounts = { ...current, std: library, native: `${library}/native` };
  // The `std` that packages have to agree with: a copy that is installed in the project or kept at
  // .antt/lib, else that of the project's own mounts, else that of the nearest package.
  let std;
  if (library !== LINK) std = path.join(HOME, "lib");
  else if (isRealFolder(path.join(dir, LINK))) std = realPath(path.join(dir, LINK));
  else {
    const { std: _std, native: _native, ...others } = current;
    const custom = Object.values(others).filter((mount) => typeof mount === "string" && !mount.startsWith(".antt/"));
    std = mountedStds(custom.flatMap((mount) => graph.reach(path.resolve(dir, mount))))[0];
  }
  for (const [libName, target] of discoverPackages(dir)) {
    if (libName === name || realPath(target) === dir || !mayMountPackage(dir, current, libName)) continue;
    const reached = graph.reach(target);
    const stds = mountedStds(reached);
    const wanted = std || stds[0];
    const other = stds.find((found) => found !== wanted);
    let problem;
    if (reached.some((project) => project.dir === dir)) problem = "it mounts this project";
    else if (reached.some((project) => needsLinks(project) && inNodeModules(project.dir))) {
      problem = "it mounts a path under .antt/, which an installed package can't have";
    } else if (other) problem = `it needs the library at ${other}, and another at ${wanted} is in use`;
    if (problem) {
      process.stderr.write(`antt: left out ${libName} (${target}): ${problem}\n`);
      delete mounts[libName]; // our own mount from before, if there is one
      continue;
    }
    std = wanted;
    mounts[libName] = mountPath(dir, target, `${PKG_LINK}/${libName}`);
  }
  return mounts;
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
  if (fs.existsSync(file)) {
    let project;
    try {
      project = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      fail(`antt-project.json is not JSON, so it is left as it is: ${error.message}`);
    }
    if (!project || typeof project !== "object" || Array.isArray(project)) {
      fail("antt-project.json is no JSON object, so it is left as it is");
    }
    if (args[0] && args[0] !== project.name) {
      fail(`antt-project.json already names the library ${JSON.stringify(project.name)}; run \`antt init\` without a name`);
    }
    const current = project.mounts ?? {};
    if (typeof current !== "object" || Array.isArray(current)) {
      fail("the mounts in antt-project.json are no JSON object, so it is left as it is");
    }
    const nextMounts = initMounts(dir, project.name, current);
    if (JSON.stringify(nextMounts) === JSON.stringify(current)) {
      linkProjects([dir]);
      return console.log("antt-project.json: its mounts are right already");
    }
    project.mounts = nextMounts;
    fs.writeFileSync(file, JSON.stringify(project, null, 2) + "\n");
    linkProjects([dir]);
    const extra = Object.keys(nextMounts).filter((key) => key !== "std" && key !== "native" && nextMounts[key] !== current[key]);
    const note = extra.length > 0 ? `; mounted ${extra.join(", ")}` : "";
    return console.log(`antt-project.json: std and native now point at ${nextMounts.std}${note}`);
  }

  const name = args[0] || path.basename(dir).replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=[0-9])/, "_");
  if (!VALID_NAME.test(name)) fail(`${JSON.stringify(name)} is no library name: use letters, digits and _`);
  const mounts = initMounts(dir, name, {});
  const added = Object.keys(mounts).filter((key) => key !== "std" && key !== "native");
  fs.writeFileSync(file, JSON.stringify({ name, mounts, "native-extensions": ["nat"] }, null, 2) + "\n");
  linkProjects([dir]);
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
  const linked = new Set(makeLinks(["lsp"]));
  require("./mcp.js").serve({
    executable,
    version: require("../package.json").version,
    // A file may lie outside the working directory, or in a project that came after the start.
    link(file) {
      const dir = projectAbove(path.dirname(file));
      // All of them, since a project alone does not tell which library those that mount it need.
      if (dir) linkProjects(new Set([dir, ...linked.add(dir)]));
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
