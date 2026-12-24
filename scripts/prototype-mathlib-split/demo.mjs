#!/usr/bin/env node
// PROTOTYPE, throwaway. See README.md in this folder.
//
// One project, from nothing: installs some of the library's packages with npm from the local
// registry, puts them together as the library `mathlib`, and has antt check one of upstream's
// examples against it. Prints what arrived and what antt said.
//
//   node demo.mjs --mathlib <rattle>/antt/mathlib --install probability,all-measure --example Probability
//
//   --install A,B     the packages to name in `npm install`, without the prefix; `all` is the umbrella
//   --example NAME    a file of upstream's mathlib/examples/src to check; none: no check
//   --name NAME       the project's folder under work/mathlib-split/demo; default: the first of --install
//   --jobs N          threads for antt check; default 8
//   --compare         compares the library that was put together with upstream's src, file by file
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { overlay } from "./overlay.mjs";
import { serve } from "./registry.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORK = path.resolve(HERE, "..", "..", "work", "mathlib-split");
const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
const mathlib = arg("--mathlib");
const install = (arg("--install") || "").split(",").filter(Boolean);
if (!mathlib || install.length === 0) {
  console.error("usage: demo.mjs --mathlib <rattle>/antt/mathlib --install A,B [--example NAME] [--name NAME] [--jobs N] [--compare]");
  process.exit(2);
}
const plan = JSON.parse(fs.readFileSync(path.join(WORK, "plan.json"), "utf8"));
const example = arg("--example");
const dir = path.join(WORK, "demo", arg("--name", install[0]));
const names = install.map((it) => (it === "all" ? plan.umbrella : `${plan.umbrella}-${it}`));

const step = (text) => console.log(`\n== ${text}`);
function run(command, args, options = {}) {
  console.log(`$ ${command} ${args.join(" ")}`);
  const started = Date.now();
  return new Promise((resolve) => {
    spawn(command, args, { cwd: dir, stdio: "inherit", ...options }).on("close", (code) => resolve({ code, seconds: (Date.now() - started) / 1000 }));
  });
}
function bytesOf(folder) {
  let bytes = 0;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    bytes += entry.isDirectory() ? bytesOf(file) : fs.statSync(file).size;
  }
  return bytes;
}
const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

const registry = await serve(path.join(WORK, "registry")); // on a free port, so that two demos can run side by side
let status = 0;
try {
  step(`a new project at ${dir}, with the scope @zeroae read from ${registry.url}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo", private: true }, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, ".npmrc"), `@zeroae:registry=${registry.url}\n`);

  step("npm install");
  // A cache of its own, so that every tarball comes from the registry in this run.
  const cache = path.join(WORK, "npm-cache");
  fs.rmSync(cache, { recursive: true, force: true });
  const installed = await run("npm", ["install", "--no-audit", "--no-fund", "--cache", cache, ...names]);
  if (installed.code !== 0) throw new Error("npm install failed");

  step("what npm installed");
  const scope = path.join(dir, "node_modules", "@zeroae");
  const arrived = fs.readdirSync(scope).sort();
  const slices = arrived.filter((it) => it.startsWith(path.basename(plan.umbrella)));
  const sliceBytes = slices.reduce((sum, it) => sum + bytesOf(path.join(scope, it)), 0);
  const wanted = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).dependencies;
  console.log(`package.json names ${Object.keys(wanted).length}: ${Object.keys(wanted).join(", ")}`);
  console.log(`node_modules/@zeroae has ${arrived.length}: ${arrived.join(" ")}`);
  const index = JSON.parse(fs.readFileSync(path.join(WORK, "registry", "index.json"), "utf8"));
  const library = Object.entries(index).filter(([name]) => name.startsWith(plan.umbrella));
  const packed = (list) => list.reduce((sum, [, it]) => sum + it.size, 0);
  const got = library.filter(([name]) => slices.includes(path.basename(name)));
  console.log(`the library's ${slices.length} of ${library.length} packages: ${mb(sliceBytes)} on disk, ${mb(packed(got))} to download;`);
  console.log(`the whole library is ${mb(plan.totalBytes)} of modules, ${mb(packed(library))} to download`);
  console.log(`in ${installed.seconds.toFixed(0)} s; the registry was asked for ${new Set(registry.asked).size} packages`);

  step("antt init, then the installed slices as one library");
  const init = await run("npx", ["antt", "init", "demo"]);
  if (init.code !== 0) throw new Error("antt init failed");
  for (const it of overlay(dir)) {
    console.log(
      `${it.library}: ${it.slices} slices as one library at ${path.relative(dir, it.folder)}: ${it.linked} modules linked; ` +
        `${it.parentsLinked + it.parentsWritten} parent files, ${it.parentsWritten} written with a shorter list of children`,
    );
  }
  console.log(fs.readFileSync(path.join(dir, "antt-project.json"), "utf8"));

  if (process.argv.includes("--compare")) {
    step("the library that was put together, against upstream's src");
    const theirs = fs.realpathSync(path.join(mathlib, "src"));
    const ours = path.join(dir, ".antt", "sliced", "mathlib", "src");
    const count = { same: 0, differ: 0, missing: 0, extra: 0 };
    const seen = new Set();
    (function walk(below) {
      for (const entry of fs.readdirSync(path.join(theirs, below), { withFileTypes: true })) {
        const rel = path.join(below, entry.name);
        if (entry.isDirectory()) {
          walk(rel);
          continue;
        }
        seen.add(rel);
        if (!fs.existsSync(path.join(ours, rel))) count.missing += 1;
        else if (fs.readFileSync(path.join(theirs, rel)).equals(fs.readFileSync(path.join(ours, rel)))) count.same += 1;
        else count.differ += 1;
      }
    })("");
    (function walk(below) {
      for (const entry of fs.readdirSync(path.join(ours, below), { withFileTypes: true })) {
        const rel = path.join(below, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (!seen.has(rel)) count.extra += 1;
      }
    })("");
    console.log(`${count.same} files the same, ${count.differ} differ, ${count.missing} of upstream's are missing, ${count.extra} are not upstream's`);
    if (count.differ + count.extra > 0) status = 1;
  }

  if (example) {
    step(`antt check of upstream's example ${example}.antt`);
    fs.copyFileSync(path.join(mathlib, "examples", "src", `${example}.antt`), path.join(dir, "src", `${example}.antt`));
    fs.writeFileSync(path.join(dir, "src", "Lib.antt"), `pub mod ${example}\n`);
    // --no-cache: everything is checked in this run, and nothing is taken from an earlier one.
    const check = await run("npx", ["antt", "check", "--no-cache", "-j", arg("--jobs", "8"), "src"]);
    console.log(`antt check ended with exit status ${check.code} after ${check.seconds.toFixed(0)} s (0 accepted, 1 refused, 2 called incorrectly, 3 could not tell)`);
    status = status || check.code;
  }
} finally {
  registry.close();
}
process.exit(status);
