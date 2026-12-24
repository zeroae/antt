#!/usr/bin/env node
// PROTOTYPE, throwaway. See README.md in this folder.
//
// For every package of the plan: takes the package with all that it depends on, as npm installs
// it, and looks whether every import of every module in it is in it too.
//
//   node verify-closed.mjs      (reads work/mathlib-split/graph.json and plan.json)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "work", "mathlib-split");
const graph = JSON.parse(fs.readFileSync(path.join(WORK, "graph.json"), "utf8"));
const plan = JSON.parse(fs.readFileSync(path.join(WORK, "plan.json"), "utf8"));
const byName = new Map(plan.packages.map((it) => [it.name, it]));
const home = new Map();
for (const it of plan.packages) {
  for (const module of it.modules) {
    if (home.has(module)) throw new Error(`${module} is in two packages`);
    home.set(module, it.name);
  }
}
let outside = 0;
let looked = 0;
for (const it of plan.packages) {
  const installed = new Set();
  const todo = [it.name];
  while (todo.length > 0) {
    const name = todo.pop();
    if (installed.has(name)) continue;
    installed.add(name);
    todo.push(...byName.get(name).needs);
  }
  const have = new Set([...installed].flatMap((name) => byName.get(name).modules));
  for (const module of have) {
    for (const needed of graph.modules[module].imports) {
      looked += 1;
      // A parent file that only lists its children is in no package: the launcher writes it.
      if (needed === "Lib" || graph.modules[needed].listOnly || have.has(needed)) continue;
      outside += 1;
      if (outside <= 5) console.log(`${it.name}: ${module} imports ${needed}, which is in ${home.get(needed)}`);
    }
  }
}
console.log(`${plan.packages.length} packages, ${home.size} modules, each in one package; ${looked} imports looked at over all installs, ${outside} lead outside the install`);
process.exit(outside ? 1 : 0);
