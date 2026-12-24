#!/usr/bin/env node
// PROTOTYPE, throwaway. See README.md in this folder.
//
// Packs every package folder with `npm pack`, as a publish would, and writes the index that
// registry.mjs serves.
//
//   node pack.mjs --antt <dist of this repo: antt and antt-<platform>> [--dist work/mathlib-split/dist] [--out work/mathlib-split/registry]
//
// The packages of --antt are an earlier build of this repo. They get this repo's version and
// launcher, so that the registry has one consistent release; the library and the binary are theirs.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
function arg(name, fallback) {
  const at = process.argv.indexOf(name);
  return at < 0 ? fallback : process.argv[at + 1];
}
const dist = path.resolve(arg("--dist", path.join(ROOT, "work", "mathlib-split", "dist")));
const out = path.resolve(arg("--out", path.join(ROOT, "work", "mathlib-split", "registry")));
const antt = arg("--antt");
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const folders = fs.readdirSync(dist).map((name) => path.join(dist, name));

if (antt) {
  const stamped = path.join(path.dirname(out), "antt-restamped");
  fs.rmSync(stamped, { recursive: true, force: true });
  const names = fs.readdirSync(antt).filter((name) => fs.existsSync(path.join(antt, name, "package.json")));
  const built = new Set(names.map((name) => JSON.parse(fs.readFileSync(path.join(antt, name, "package.json"), "utf8")).name));
  for (const name of names) {
    const to = path.join(stamped, name);
    fs.cpSync(path.join(antt, name), to, { recursive: true });
    const file = path.join(to, "package.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    manifest.version = version;
    // Only the platforms that were built are in this registry.
    if (manifest.optionalDependencies) {
      manifest.optionalDependencies = Object.fromEntries(Object.keys(manifest.optionalDependencies).filter((it) => built.has(it)).map((it) => [it, version]));
    }
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
    if (manifest.bin) fs.cpSync(path.join(ROOT, "packages", "antt", "bin"), path.join(to, "bin"), { recursive: true });
    folders.push(to);
  }
}

const index = {};
let next = 0;
async function worker() {
  while (next < folders.length) {
    const folder = folders[next++];
    const { stdout } = await run("npm", ["pack", "--json", "--pack-destination", out], { cwd: folder, maxBuffer: 1 << 28 });
    const [packed] = JSON.parse(stdout);
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
    index[manifest.name] = {
      manifest,
      file: path.basename(packed.filename.replace("@", "").replace("/", "-")),
      integrity: packed.integrity,
      shasum: packed.shasum,
      size: packed.size,
      unpackedSize: packed.unpackedSize,
      files: packed.entryCount,
    };
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
for (const [name, it] of Object.entries(index)) {
  if (!fs.existsSync(path.join(out, it.file))) throw new Error(`npm pack of ${name} did not write ${it.file}`);
}
const sorted = Object.fromEntries(Object.entries(index).sort(([a], [b]) => a.localeCompare(b)));
fs.writeFileSync(path.join(out, "index.json"), JSON.stringify(sorted, null, 2) + "\n");

const mb = (bytes) => (bytes / 1e6).toFixed(1).padStart(7);
const all = Object.values(sorted);
const sum = (key, list = all) => list.reduce((total, it) => total + it[key], 0);
const slices = Object.entries(sorted).filter(([, it]) => it.manifest.antt?.slice || it.manifest.antt?.sliced).map(([, it]) => it);
console.log(`${out}: ${all.length} tarballs`);
console.log(`  the library's ${slices.length} packages: ${mb(sum("size", slices))} MB packed, ${mb(sum("unpackedSize", slices))} MB unpacked`);
const largest = Object.entries(sorted).sort(([, a], [, b]) => b.size - a.size).slice(0, 5);
for (const [name, it] of largest) console.log(`  ${mb(it.size)} MB packed  ${mb(it.unpackedSize)} MB unpacked  ${name}`);
