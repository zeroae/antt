#!/usr/bin/env node
// PROTOTYPE, throwaway. See README.md in this folder.
//
// Writes the npm packages of a plan: one folder for each package of plan.json, and the base
// package that they all need.
//
//   node assemble.mjs --mathlib <rattle>/antt/mathlib [--plan work/mathlib-split/plan.json] [--out work/mathlib-split/dist]
//
// A package of the plan is a SLICE of the one library `mathlib`: some of its module files, at
// their own paths under src/. It is no AnTT library by itself: overlay.mjs, which stands for the
// launcher of @zeroae/antt, puts the installed slices together as one library in the project.
//
// The base package has what is not a module: the library's project file, as data in its
// package.json; the skeleton, which is the parent files that only list their children; the small
// library `coded` that the port rests on; the guides and the licenses.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
function arg(name, fallback) {
  const at = process.argv.indexOf(name);
  return at < 0 ? fallback : process.argv[at + 1];
}
const mathlib = arg("--mathlib");
if (!mathlib) {
  console.error("usage: assemble.mjs --mathlib <rattle>/antt/mathlib [--plan plan.json] [--out dist]");
  process.exit(2);
}
const plan = JSON.parse(fs.readFileSync(path.resolve(arg("--plan", path.join(ROOT, "work", "mathlib-split", "plan.json"))), "utf8"));
const out = path.resolve(arg("--out", path.join(ROOT, "work", "mathlib-split", "dist")));
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const upstream = JSON.parse(fs.readFileSync(path.join(ROOT, "upstream.json"), "utf8"));
const main = JSON.parse(fs.readFileSync(path.join(ROOT, "packages", "antt", "package.json"), "utf8"));
const SRC = fs.realpathSync(path.join(mathlib, "src"));
const at = `anthropics/rattle@${upstream.commit.slice(0, 7)}`;
const LIBRARY = "mathlib";
const BASE = `${plan.umbrella}-base`;

function copyTree(from, to) {
  const stat = fs.statSync(from); // follows a link, as upstream keeps ported files under third_party/
  if (!stat.isDirectory()) return fs.copyFileSync(from, to);
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name));
}
const folderOf = (name) => path.join(out, name.slice(name.indexOf("/") + 1));
function writePackage(name, manifest, readme) {
  const dir = folderOf(name);
  fs.mkdirSync(dir, { recursive: true });
  for (const file of ["LICENSE", "NOTICE.md"]) fs.copyFileSync(path.join(mathlib, file), path.join(dir, file));
  fs.writeFileSync(path.join(dir, "README.md"), readme);
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify(
      {
        name,
        version,
        ...manifest,
        license: "Apache-2.0",
        repository: main.repository,
        homepage: main.homepage,
        upstream: { repository: upstream.repository, commit: upstream.commit },
      },
      null,
      2,
    ) + "\n",
  );
  return dir;
}
const unofficial = "An unofficial build. It is not made, published or supported by Anthropic.\n";

fs.rmSync(out, { recursive: true, force: true });

// ---------------------------------------------------------------- the base package
const project = JSON.parse(fs.readFileSync(path.join(mathlib, "antt-project.json"), "utf8"));
// Where each mount of the library's own project file leads, once installed: into the base
// package ("base:"), or into the lib/ of @zeroae/antt ("std:").
const mounts = {};
for (const [name, to] of Object.entries(project.mounts)) {
  if (to === "coded") mounts[name] = "base:coded";
  else if (to === "../lib" || to.startsWith("../lib/")) mounts[name] = `std:${to.slice("../lib/".length)}`;
  else throw new Error(`upstream's mathlib mounts ${name} at ${to}, which this prototype does not place`);
}
const base = writePackage(
  BASE,
  {
    description: `AnTT's Mathlib port: its project file, the library coded, the guides and the licenses; the other ${plan.umbrella}-* packages need it (${at})`,
    files: ["coded", "docs", "skeleton", "third_party", "LICENSE", "NOTICE.md"],
    peerDependencies: { "@zeroae/antt": version },
    antt: {
      format: 1,
      libraries: { coded: "coded" },
      sliced: {
        [LIBRARY]: { skeleton: `skeleton/${LIBRARY}`, mounts, "native-extensions": project["native-extensions"], axioms: project.axioms },
      },
    },
  },
  `# ${BASE}\n\nWhat every package of AnTT's Mathlib port needs and that is no module: the library's project file, ` +
    "the library `coded`, upstream's guides (`docs/GUIDE.md` first) and the licenses. " +
    `Install an area's package, such as \`${plan.umbrella}-probability\`, or all of them as \`${plan.umbrella}\`.\n\n${unofficial}`,
);
copyTree(path.join(mathlib, "coded"), path.join(base, "coded"));
{
  // coded mounts std two folders up in upstream's tree; here it is the package beside this one.
  const file = path.join(base, "coded", "antt-project.json");
  const coded = JSON.parse(fs.readFileSync(file, "utf8"));
  if (JSON.stringify(coded.mounts) !== JSON.stringify({ std: "../../lib" })) throw new Error("coded's mounts changed upstream");
  coded.mounts.std = "../../antt/lib";
  fs.writeFileSync(file, JSON.stringify(coded, null, 2) + "\n");
}
fs.mkdirSync(path.join(base, "docs"));
for (const file of ["GUIDE.md", "NOTATION.md", "TRUST.md", "README.md"]) fs.copyFileSync(path.join(mathlib, file), path.join(base, "docs", file));
// NOTICE.md names each third party's license file by its path under third_party/.
for (const entry of fs.readdirSync(path.join(mathlib, "third_party"), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  for (const file of fs.readdirSync(path.join(mathlib, "third_party", entry.name))) {
    if (!/^(LICEN[CS]E|NOTICE|COPYRIGHT|COPYING)/i.test(file)) continue;
    fs.mkdirSync(path.join(base, "third_party", entry.name), { recursive: true });
    fs.copyFileSync(path.join(mathlib, "third_party", entry.name, file), path.join(base, "third_party", entry.name, file));
  }
}

// The skeleton: each parent file of the library, with the lines that list its children. A parent
// that also has text of its own is a module of some slice, and here it is those lines alone.
// The files under src that are no modules (copies of license files) are here too.
const inSlice = new Set(plan.packages.flatMap((it) => it.modules));
const CHILD = /^pub mod (\S+)\n/gm;
let parents = 0;
(function walk(below) {
  for (const entry of fs.readdirSync(path.join(SRC, below), { withFileTypes: true })) {
    const rel = path.join(below, entry.name);
    const to = path.join(base, "skeleton", LIBRARY, rel);
    if (entry.isDirectory()) {
      walk(rel);
      continue;
    }
    const module = rel.endsWith(".antt") ? rel.slice(0, -".antt".length) : undefined;
    const isParent = module === "Lib" || (module && fs.existsSync(path.join(SRC, module)));
    if (module && !isParent && !inSlice.has(module.split(path.sep).join("."))) throw new Error(`${rel} is in no package of the plan`);
    if (module && !isParent) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (!module || !inSlice.has(module.split(path.sep).join("."))) fs.copyFileSync(path.join(SRC, rel), to);
    else fs.writeFileSync(to, fs.readFileSync(path.join(SRC, rel), "utf8").match(CHILD).join(""));
    parents += module ? 1 : 0;
  }
})("");

// ---------------------------------------------------------------- the slices
const describe = {
  area: (short, count) => `AnTT's Mathlib port, the area ${short}: install it to import all of that folder. It holds the ${count} modules that this area alone needs`,
  set: (short, count) => `AnTT's Mathlib port, the instance set ${short.replace("-", "_")} with the helper modules that upstream's examples import beside it (${count} modules of its own)`,
  shared: (_, count) => `AnTT's Mathlib port: ${count} modules that several areas need. An area's package brings it; don't name it yourself`,
  umbrella: (_, count) => `AnTT's Mathlib port, whole: every area and instance set, and the ${count} modules that need several of them`,
};
let files = 0;
for (const it of plan.packages) {
  const short = it.name === plan.umbrella ? "" : it.name.slice(plan.umbrella.length + 1);
  const dependencies = Object.fromEntries([BASE, ...it.needs].map((name) => [name, version]));
  const dir = writePackage(
    it.name,
    {
      description: `${describe[it.kind](short, it.modules.length)} (${at})`,
      files: ["src", "LICENSE", "NOTICE.md"],
      dependencies,
      antt: { format: 1, slice: { of: LIBRARY, src: "src" } },
    },
    `# ${it.name}\n\n${describe[it.kind](short, it.modules.length)}.\n\n` +
      `A part of the one AnTT library \`${LIBRARY}\`. With [@zeroae/antt](https://www.npmjs.com/package/@zeroae/antt), ` +
      `\`antt init\` mounts the installed parts as \`${LIBRARY}\`; import a module as \`${LIBRARY}.Area.Module\`. ` +
      `The guides are in \`${BASE}/docs\`.\n\n${unofficial}`,
  );
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  for (const module of it.modules) {
    const rel = module.replaceAll(".", "/") + ".antt";
    fs.mkdirSync(path.dirname(path.join(dir, "src", rel)), { recursive: true });
    fs.copyFileSync(path.join(SRC, rel), path.join(dir, "src", rel));
    files += 1;
  }
}
console.log(`${out}: ${plan.packages.length} packages of ${LIBRARY} with ${files} modules, and ${BASE} with ${parents} parent files, at version ${version}`);
