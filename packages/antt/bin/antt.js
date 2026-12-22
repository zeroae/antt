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

// The path a project file names the library by, the same on every machine: the package's own
// path when it is installed in the project, else a link in the project that this launcher makes.
function libraryPath(projectDir) {
  const relative = path.relative(projectDir, path.join(HOME, "lib"));
  const inside = !relative.startsWith("..") && !path.isAbsolute(relative);
  return inside ? relative.split(path.sep).join("/") : LINK;
}

// Points <projectDir>/.antt/lib at this package's library. Leaves anything there that is not
// a link of ours: a real folder at .antt/lib, or a .antt that is itself a link.
function makeLink(projectDir) {
  const folder = path.join(projectDir, ".antt");
  const link = path.join(projectDir, LINK);
  const target = path.join(HOME, "lib");
  try {
    fs.mkdirSync(folder, { recursive: true });
    if (!fs.lstatSync(folder).isDirectory()) return;
    const there = fs.lstatSync(link, { throwIfNoEntry: false });
    if (there && !there.isSymbolicLink()) return;
    if (there && fs.readlinkSync(link) === target) return;
    const ignore = path.join(folder, ".gitignore");
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n");
    // Made aside and renamed, so that a command running beside this one never finds it missing.
    const aside = `${link}.${process.pid}`;
    fs.symlinkSync(target, aside, "junction");
    fs.renameSync(aside, link);
  } catch (error) {
    process.stderr.write(`antt: could not link the library at ${link}: ${error.message}\n`);
  }
}

// Makes the link of the project in `dir` if its file mounts one, and of the projects it mounts.
function linkProject(dir, seen) {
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
  if (paths.some(own)) makeLink(dir);
  for (const mount of paths) if (!own(mount)) linkProject(path.resolve(dir, mount), seen);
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

function init(args) {
  const usage =
    "usage: antt init [NAME]\n" +
    "In the current folder, writes antt-project.json with the library of this package mounted as\n" +
    "`std` and `native`, and an empty src/Lib.antt. NAME is the library's name; the default is the\n" +
    "folder's name. If the project file exists, only its `std` and `native` mounts are set again.";
  if (args.length > 1 || (args[0] || "").startsWith("-")) fail(usage);
  const dir = process.cwd();
  const file = path.join(dir, PROJECT_FILE);
  const library = libraryPath(dir);
  const mounts = { std: library, native: `${library}/native` };
  if (library === LINK) makeLink(dir);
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
    const before = JSON.stringify(project.mounts || {});
    project.mounts = { ...project.mounts, ...mounts };
    if (JSON.stringify(project.mounts) === before) return console.log("antt-project.json: its mounts are right already");
    fs.writeFileSync(file, JSON.stringify(project, null, 2) + "\n");
    return console.log(`antt-project.json: std and native now point at ${mounts.std}`);
  }
  const name = args[0] || path.basename(dir).replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=[0-9])/, "_");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail(`${JSON.stringify(name)} is no library name: use letters, digits and _`);
  fs.writeFileSync(file, JSON.stringify({ name, mounts, "native-extensions": ["nat"] }, null, 2) + "\n");
  const root = path.join(dir, "src", "Lib.antt");
  if (!fs.existsSync(root)) {
    fs.mkdirSync(path.dirname(root), { recursive: true });
    fs.writeFileSync(root, "");
  }
  console.log(
    `Library ${name}: antt-project.json and src/Lib.antt.\n` +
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
