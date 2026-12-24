#!/usr/bin/env node
// PROTOTYPE, throwaway. See README.md in this folder.
//
// Reads upstream's Mathlib port and writes the import graph of its modules.
//
//   node graph.mjs --mathlib <rattle>/antt/mathlib [--out work/mathlib-split/graph.json]
//
// It also reads mathlib/examples/src, upstream's checked example files, as `clients`: files
// outside the library that import it, which plan.mjs uses to test a split.
//
// The rules for what a file names are those of upstream's tools/reach.py (`named`), ported line
// by line, so that a module's closure here is what `reach.py` would copy.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function arg(name, fallback) {
  const at = process.argv.indexOf(name);
  return at < 0 ? fallback : process.argv[at + 1];
}
const mathlib = arg("--mathlib");
if (!mathlib) {
  console.error("usage: graph.mjs --mathlib <rattle>/antt/mathlib [--out graph.json]");
  process.exit(2);
}
const out = path.resolve(arg("--out", path.join(ROOT, "work", "mathlib-split", "graph.json")));
const SRC = fs.realpathSync(path.join(mathlib, "src"));

// Every module file, by its dotted path ("Algebra.Group.Defs"), and every folder.
const files = new Map(); // dotted path -> bytes
const folders = new Set();
(function walk(dir, dotted) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const name = dotted ? `${dotted}.${entry.name}` : entry.name;
      folders.add(name);
      walk(full, name);
    } else if (entry.name.endsWith(".antt")) {
      const stem = entry.name.slice(0, -5);
      files.set(dotted ? `${dotted}.${stem}` : stem, fs.statSync(full).size);
    }
  }
})(SRC, "");

const CHILD = /^pub mod (\S+)\n/gm;
const COMMENT = /(?<!\S)-- .*/g;
const PATH = /(?<![\p{L}\p{N}_.'-])mathlib\.([^\s(){}\[\]⦃⦄,;]+)/gu;
const WORD = /[^\s(){}\[\]⦃⦄,;]+/g;

const fileOfCache = new Map();
// The module of the longest beginning of the dotted path that is a file, or undefined.
function fileOf(dotted) {
  if (fileOfCache.has(dotted)) return fileOfCache.get(dotted);
  let found;
  if (files.has(dotted)) found = dotted;
  else {
    const cut = dotted.lastIndexOf(".");
    found = cut < 0 ? undefined : fileOf(dotted.slice(0, cut));
  }
  fileOfCache.set(dotted, found);
  return found;
}

const last = (dotted) => dotted.slice(dotted.lastIndexOf(".") + 1);

function named(own, raw) {
  const text = raw.replace(COMMENT, "").replace(CHILD, "");
  const paths = new Set([...text.replaceAll("package.mathlib.", "mathlib.").matchAll(PATH)].map((m) => m[1]));
  const inFolders = new Set([...paths, own].filter((it) => it && folders.has(it)));
  const fromHeads = new Set([...text.matchAll(/from\s+mathlib\.(\S+)/g)].map((m) => m[1]));
  // In Order.antt, and after `from mathlib.Order use`, `Basic` means Order/Basic.antt.
  const opened = [...inFolders].filter((it) => it === own || fromHeads.has(it));
  const short = [...inFolders].map((it) => [last(it), it]);
  for (const m of text.matchAll(/mathlib\.(\S+)\s+as\s+(\S+)/g)) if (inFolders.has(m[1])) short.push([m[2], m[1]]);
  // A file outside the library names a folder's modules after `from Folder use` too.
  const heads = own ? [] : [...text.matchAll(/from\s+(\S+)\s+use/g)].map((m) => m[1]);
  for (const [b, a] of short) if (heads.includes(b) && !opened.includes(a)) opened.push(a);
  if (inFolders.size > 0) {
    for (const word of new Set(text.match(WORD) || [])) {
      const dot = word.indexOf(".");
      const head = dot < 0 ? word : word.slice(0, dot);
      const rest = dot < 0 ? "" : word.slice(dot + 1);
      for (const it of opened) if (fileOf(`${it}.${head}`) !== fileOf(it)) paths.add(`${it}.${word}`);
      if (rest) for (const [b, a] of short) if (b === head) paths.add(`${a}.${rest}`);
    }
  }
  const found = new Set();
  for (const it of paths) {
    const file = fileOf(it);
    if (file && file !== own) found.add(file);
  }
  return [...found].sort();
}

const modules = {};
for (const dotted of [...files.keys()].sort()) {
  const file = path.join(SRC, dotted.replaceAll(".", "/") + ".antt");
  const raw = fs.readFileSync(file, "utf8");
  const children = [...raw.matchAll(CHILD)].map((m) => m[1]);
  // A parent that only lists its children, as most do: the comment lines and `pub mod` lines.
  const listOnly = !/^(?!pub mod \S+$|--|$)/m.test(raw);
  modules[dotted] = { bytes: files.get(dotted), imports: named(dotted, raw), children, listOnly };
}

const clients = {};
const examples = path.join(mathlib, "examples", "src");
for (const name of fs.existsSync(examples) ? fs.readdirSync(examples).sort() : []) {
  if (!name.endsWith(".antt") || name === "Lib.antt") continue;
  clients[name.slice(0, -5)] = named("", fs.readFileSync(path.join(examples, name), "utf8"));
}

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ src: SRC, modules, clients }) + "\n");
const edges = Object.values(modules).reduce((n, m) => n + m.imports.length, 0);
console.log(`${Object.keys(modules).length} modules, ${edges} import edges, ${Object.keys(clients).length} example files -> ${out}`);
