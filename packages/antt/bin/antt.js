#!/usr/bin/env node
// The launcher of @zeroae/antt. It runs the antt executable of the platform's package
// and adds two commands of its own: `antt home` and `antt init`.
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
  if (args.length === 1 && PLACES[args[0]]) return console.log(path.join(HOME, PLACES[args[0]]));
  fail(
    "usage: antt home [lib|docs|native]\n" +
      "Prints the folder of this package, which holds AnTT's lib/ and docs/, or one folder in it.",
  );
}

// The path a project file names the library by: relative when this package lies inside
// the project (a local install), so that the file reads the same on every machine.
function mountPath(projectDir, target) {
  const relative = path.relative(projectDir, target);
  const inside = relative && !relative.startsWith("..") && !path.isAbsolute(relative);
  return inside ? relative.split(path.sep).join("/") : target;
}

function init(args) {
  const usage =
    "usage: antt init [NAME]\n" +
    "In the current folder, writes antt-project.json with the library of this package mounted as\n" +
    "`std` and `native`, and an empty src/Lib.antt. NAME is the library's name; the default is the\n" +
    "folder's name. If the project file exists, only its `std` and `native` mounts are set again.";
  if (args.length > 1 || (args[0] || "").startsWith("-")) fail(usage);
  const dir = process.cwd();
  const file = path.join(dir, "antt-project.json");
  const mounts = {
    std: mountPath(dir, path.join(HOME, "lib")),
    native: mountPath(dir, path.join(HOME, "lib", "native")),
  };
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

function run(args) {
  const child = spawn(binary(), args, { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("error", (error) => fail(`could not start ${binary()}: ${error.message}`));
  child.on("exit", (code, signal) => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
    } else {
      if (code === 0 && (args.length === 0 || (args.length === 1 && ["help", "--help", "-h"].includes(args[0])))) {
        process.stdout.write(
          "added by the package @zeroae/antt: antt init [NAME] (start a project on the bundled library) | antt home [lib|docs|native] (where the bundled library and docs are)\n",
        );
      }
      process.exit(code ?? 1);
    }
  });
}

const [command, ...rest] = process.argv.slice(2);
if (command === "home") home(rest);
else if (command === "init") init(rest);
else run(process.argv.slice(2));
