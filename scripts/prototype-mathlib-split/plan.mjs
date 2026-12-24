#!/usr/bin/env node
// PROTOTYPE, throwaway. See README.md in this folder.
//
// Cuts the modules of upstream's Mathlib port into npm packages, so that no package needs a
// package that needs it, and so that a project installs little more than it uses.
//
//   node plan.mjs [--graph work/mathlib-split/graph.json] [--config split.json] [--out work/mathlib-split/plan.json]
//                 [--shared N]
//
// What a project asks for is a TARGET: an area (a top-level folder of mathlib/src, such as
// Probability) or an instance set (a module such as Instances.Measure, which a file imports to
// have `all_measure`). Taken whole, 35 of the 43 folders import each other in one cycle, so
// "a package is a folder" can't be had. What can:
//
//   1. For each target, find what it needs: its modules and all that they import.
//   2. A helper module that no target needs (a rule set, a solver's adapter) goes to each
//      target that has all it imports; if there is none, it stays in the umbrella package.
//      An instance set also has the helper modules that upstream's examples of it import.
//   3. Group the modules by the set of targets that need them. A module that one target alone
//      needs is that target's own; the others are shared.
//   4. Merge the shared groups until `shared` are left, each time the two that cost least: a
//      merge makes some targets install what they don't need, and its cost grows with the
//      square of those bytes, so that no one target bears most of it. No merge may make a
//      cycle.
//
// A target's package holds the modules that it alone needs, and needs the shared packages
// that hold the rest. Installing it brings all that the target needs, and so, for an area,
// its whole folder.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
function arg(name, fallback) {
  const at = process.argv.indexOf(name);
  return at < 0 ? fallback : process.argv[at + 1];
}
const graphFile = path.resolve(arg("--graph", path.join(ROOT, "work", "mathlib-split", "graph.json")));
const config = JSON.parse(fs.readFileSync(path.resolve(arg("--config", path.join(HERE, "split.json"))), "utf8"));
const out = path.resolve(arg("--out", path.join(ROOT, "work", "mathlib-split", "plan.json")));
const graph = JSON.parse(fs.readFileSync(graphFile, "utf8"));
const sharedWanted = Number(arg("--shared", config.shared));

// ---------------------------------------------------------------- modules
// A parent that only lists its children is no module here: the launcher writes each parent
// with the children that are installed, from a skeleton that every package carries.
const names = Object.keys(graph.modules).filter((m) => m !== "Lib" && !graph.modules[m].listOnly);
const N = names.length;
const id = new Map(names.map((m, i) => [m, i]));
const bytes = names.map((m) => graph.modules[m].bytes);
const imports = names.map((m) => graph.modules[m].imports.map((i) => id.get(i)).filter((i) => i !== undefined));
const everyModule = [...names.keys()];
const sum = (ids) => ids.reduce((n, m) => n + bytes[m], 0);
const total = sum(everyModule);
const mb = (n) => (n / 1e6).toFixed(1);
const popcount = (x) => {
  let n = 0;
  for (; x; x &= x - 1) n++;
  return n;
};
function closureOf(seed) {
  const seen = new Uint8Array(N);
  const todo = [...seed];
  for (const m of todo) seen[m] = 1;
  while (todo.length) {
    for (const i of imports[todo.pop()]) {
      if (!seen[i]) {
        seen[i] = 1;
        todo.push(i);
      }
    }
  }
  return seen;
}
const members = (seen) => everyModule.filter((m) => seen[m]);

// ---------------------------------------------------------------- targets
const areaOf = (m) => (m.indexOf(".") < 0 ? m : m.slice(0, m.indexOf(".")));
const mergedInto = new Map(Object.entries(config.merge).flatMap(([to, from]) => from.map((a) => [a, to])));
const floating = new Set(config.floating);
const kebab = (area) => area.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
const areaName = (m) => (floating.has(areaOf(m)) ? undefined : mergedInto.get(areaOf(m)) || kebab(areaOf(m)));
const under = (prefix) => {
  const found = everyModule.filter((m) => names[m] === prefix || names[m].startsWith(`${prefix}.`));
  if (found.length === 0) throw new Error(`split.json names ${prefix}, and no module has that name`);
  return found;
};
const targets = [
  ...[...new Set(names.map(areaName).filter(Boolean))].sort().map((name) => ({
    name,
    kind: "area",
    roots: everyModule.filter((m) => areaName(names[m]) === name),
  })),
  ...Object.entries(config.sets).map(([name, prefixes]) => ({ name, kind: "set", roots: prefixes.flatMap(under) })),
];
// Upstream's example files show what a file that uses an instance set imports beside it: rule
// sets, solvers' adapters. A set's package has those helper modules too, so that each example
// checks with its set and the areas that it names. An example that imports two sets counts
// for the larger.
{
  const sets = targets.filter((target) => target.kind === "set");
  const size = new Map(sets.map((target) => [target, sum(members(closureOf(target.roots)))]));
  for (const list of Object.values(graph.clients || {})) {
    const direct = list.map((m) => id.get(m)).filter((m) => m !== undefined);
    const used = sets.filter((target) => direct.includes(target.roots[0])).sort((a, b) => size.get(b) - size.get(a))[0];
    if (!used) continue;
    for (const m of direct) if (floating.has(areaOf(names[m])) && !used.roots.includes(m)) used.roots.push(m);
  }
}
const T = targets.length;
if (T > 62) throw new Error("more than 62 targets: their sets no longer fit two 31-bit masks");

// Sets of targets are two 31-bit masks, [low, high].
const WORD = 31;
const ALL = [T >= WORD ? 2 ** WORD - 1 : 2 ** T - 1, T > WORD ? 2 ** (T - WORD) - 1 : 0];
const low = new Int32Array(N); // low[m], high[m]: the targets that need m
const high = new Int32Array(N);
const inMask = (m, t) => (t < WORD ? (low[m] >>> t) & 1 : (high[m] >>> (t - WORD)) & 1);
const addTo = (m, t) => (t < WORD ? (low[m] |= 1 << t) : (high[m] |= 1 << (t - WORD)));
// Calls f with each target in the masks.
function eachTarget(lo, hi, f) {
  for (let rest = lo; rest; rest &= rest - 1) f(31 - Math.clz32(rest & -rest));
  for (let rest = hi; rest; rest &= rest - 1) f(WORD + 31 - Math.clz32(rest & -rest));
}

// ---------------------------------------------------------------- what each target needs
const floor = targets.map((target) => {
  const seen = closureOf(target.roots);
  for (let m = 0; m < N; m++) if (seen[m]) addTo(m, targets.indexOf(target));
  return sum(members(seen));
});
// Imports first. reach.py's rules find a few cycles between files, which this order cuts.
const order = [];
{
  const state = new Uint8Array(N);
  for (let root = 0; root < N; root++) {
    if (state[root]) continue;
    const work = [[root, 0]];
    state[root] = 1;
    while (work.length) {
      const top = work[work.length - 1];
      if (top[1] < imports[top[0]].length) {
        const next = imports[top[0]][top[1]++];
        if (!state[next]) {
          state[next] = 1;
          work.push([next, 0]);
        }
      } else order.push(work.pop()[0]);
    }
  }
}
// A module that no target needs goes with every target that has all it imports: it costs
// such a target its own size and nothing more.
const unclaimed = (m) => low[m] === 0 && high[m] === 0;
function giveFree() {
  for (const m of order) {
    if (!unclaimed(m)) continue;
    let lo = ALL[0];
    let hi = ALL[1];
    for (const i of imports[m]) {
      lo &= low[i];
      hi &= high[i];
    }
    low[m] = lo;
    high[m] = hi;
  }
}
giveFree();
const extras = everyModule.filter(unclaimed); // the umbrella's own modules
const asked = targets.map((_, t) => sum(everyModule.filter((m) => inMask(m, t))));

// ---------------------------------------------------------------- groups
const partOf = new Int32Array(N).fill(-1);
const parts = [];
{
  const byMask = new Map();
  for (let m = 0; m < N; m++) {
    if (unclaimed(m)) continue;
    const key = `${low[m]}:${high[m]}`;
    if (!byMask.has(key)) {
      const single = popcount(low[m]) + popcount(high[m]) === 1;
      const own = !single ? -1 : low[m] ? 31 - Math.clz32(low[m]) : WORD + 31 - Math.clz32(high[m]);
      byMask.set(key, parts.length);
      parts.push({ lo: low[m], hi: high[m], bytes: 0, own, modules: [], needs: new Set(), alive: true });
    }
    const p = byMask.get(key);
    partOf[m] = p;
    parts[p].bytes += bytes[m];
    parts[p].modules.push(m);
  }
  for (let m = 0; m < N; m++) {
    if (partOf[m] < 0) continue;
    for (const i of imports[m]) if (partOf[i] !== partOf[m]) parts[partOf[m]].needs.add(partOf[i]);
  }
}
const groups = parts.length;

// ---------------------------------------------------------------- merges
// A part's masks say which targets install it. They hold every target of the masks of the
// parts that need it: who installs a part installs what it needs. So merging x and y gives
// both the targets of either, and gives those targets to all that x and y need.
// lacking[p][t]: the bytes of p and of what p needs that target t does not install yet. The
// cost of a merge is those bytes, for each target that one side brings to the other.
const n = parts.length;
const WP = Math.ceil(n / 32);
const reachBits = new Uint32Array(n * WP); // what p needs, at any remove, and p itself
const has = (p, q) => (reachBits[p * WP + (q >> 5)] >>> (q & 31)) & 1;
{
  const done = new Uint8Array(n);
  const visit = (p) => {
    if (done[p]) return;
    done[p] = 1;
    reachBits[p * WP + (p >> 5)] |= 1 << (p & 31);
    for (const q of parts[p].needs) {
      visit(q);
      for (let k = 0; k < WP; k++) reachBits[p * WP + k] |= reachBits[q * WP + k];
    }
  };
  for (let p = 0; p < n; p++) visit(p);
}
const lacking = new Float64Array(n * T);
function recount(p) {
  lacking.fill(0, p * T, p * T + T);
  for (let q = 0; q < n; q++) {
    if (!parts[q].alive || !has(p, q)) continue;
    const size = parts[q].bytes;
    eachTarget(~parts[q].lo & ALL[0], ~parts[q].hi & ALL[1], (t) => (lacking[p * T + t] += size));
  }
}
const mergeable = (p) => parts[p].alive && parts[p].own < 0; // a target's own modules stay its own
for (let p = 0; p < n; p++) if (mergeable(p)) recount(p);
// What it costs to give part p the targets of the masks: for each such target, the square of
// what it then installs beyond its needs, less the square of what it did. Squares, so that
// the merges spread what they add over the targets and don't heap it on a few.
const over = new Float64Array(T); // what target t installs beyond its needs, so far
function bring(p, lo, hi) {
  let cost = 0;
  const base = p * T;
  for (let rest = lo & ~parts[p].lo; rest; rest &= rest - 1) {
    const t = 31 - Math.clz32(rest & -rest);
    cost += lacking[base + t] * (2 * over[t] + lacking[base + t]);
  }
  for (let rest = hi & ~parts[p].hi; rest; rest &= rest - 1) {
    const t = WORD + 31 - Math.clz32(rest & -rest);
    cost += lacking[base + t] * (2 * over[t] + lacking[base + t]);
  }
  return cost;
}
// Merging x and y makes a cycle if one reaches the other through a third part.
const through = (x, y) => [...parts[x].needs].some((c) => c !== y && has(c, y));
// nearest[x]: the cheapest part to merge x with, among those after it. Recomputed for a part
// when it or something it needs changed, and for the parts whose nearest was such a part.
const nearest = new Int32Array(n).fill(-1);
const nearestCost = new Float64Array(n).fill(Infinity);
function findNearest(x) {
  nearest[x] = -1;
  nearestCost[x] = Infinity;
  for (let y = x + 1; y < n; y++) {
    if (!mergeable(y)) continue;
    const cost = bring(x, parts[y].lo, parts[y].hi) + bring(y, parts[x].lo, parts[x].hi);
    if (cost < nearestCost[x] && !through(x, y) && !through(y, x)) {
      nearestCost[x] = cost;
      nearest[x] = y;
    }
  }
}
for (let p = 0; p < n; p++) if (mergeable(p)) findNearest(p);
let sharedAlive = parts.filter((_, p) => mergeable(p)).length;
while (sharedAlive > sharedWanted) {
  // A cost only grows as the targets install more, so a part's nearest may be out of date:
  // ask the cheapest again, until the cheapest is one that was just asked.
  let x = -1;
  for (let asked = -1; ; asked = x) {
    x = -1;
    for (let p = 0; p < n; p++) if (mergeable(p) && nearest[p] >= 0 && (x < 0 || nearestCost[p] < nearestCost[x])) x = p;
    if (x < 0 || x === asked) break;
    findNearest(x);
  }
  if (x < 0) break;
  const y = nearest[x];
  const into = parts[x];
  const from = parts[y];
  eachTarget(from.lo & ~into.lo, from.hi & ~into.hi, (t) => (over[t] += lacking[x * T + t]));
  eachTarget(into.lo & ~from.lo, into.hi & ~from.hi, (t) => (over[t] += lacking[y * T + t]));
  into.lo |= from.lo;
  into.hi |= from.hi;
  into.bytes += from.bytes;
  for (const m of from.modules) {
    partOf[m] = x;
    into.modules.push(m);
  }
  for (const q of from.needs) into.needs.add(q);
  into.needs.delete(x);
  into.needs.delete(y);
  from.alive = false;
  for (const part of parts) if (part.alive && part.needs.delete(y) && part !== into) part.needs.add(x);
  for (let k = 0; k < WP; k++) reachBits[x * WP + k] |= reachBits[y * WP + k];
  const moved = [x];
  for (let p = 0; p < n; p++) {
    if (!parts[p].alive || p === x) continue;
    if (has(p, x) || has(p, y)) for (let k = 0; k < WP; k++) reachBits[p * WP + k] |= reachBits[x * WP + k];
    if (has(x, p) && ((parts[p].lo | into.lo) !== parts[p].lo || (parts[p].hi | into.hi) !== parts[p].hi)) {
      parts[p].lo |= into.lo;
      parts[p].hi |= into.hi;
      moved.push(p);
    }
  }
  // A merge changes what is reachable, so every part asks again whether its merge makes a cycle.
  const stale = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (!mergeable(p)) continue;
    if (moved.some((q) => has(p, q))) {
      recount(p);
      stale[p] = 1;
    }
  }
  for (let p = 0; p < n; p++) {
    if (!mergeable(p)) continue;
    if (stale[p] || nearest[p] < 0 || !parts[nearest[p]].alive || stale[nearest[p]]) findNearest(p);
    else {
      // A part that changed may have come nearer to p than p's nearest.
      for (let q = p + 1; q < n; q++) {
        if (!stale[q] || !mergeable(q)) continue;
        const cost = bring(p, parts[q].lo, parts[q].hi) + bring(q, parts[p].lo, parts[p].hi);
        if (cost < nearestCost[p] && !through(p, q) && !through(q, p)) {
          nearestCost[p] = cost;
          nearest[p] = q;
        }
      }
      if (through(p, nearest[p]) || through(nearest[p], p)) findNearest(p);
    }
  }
  sharedAlive--;
}

// ---------------------------------------------------------------- packages
// One for each target (empty if nothing is the target's own), then the shared ones, the one
// that most targets need first, then the umbrella.
const kept = parts.map((part, p) => ({ ...part, p })).filter((part) => part.alive);
const width = (part) => popcount(part.lo) + popcount(part.hi);
const shared = kept.filter((part) => part.own < 0).sort((a, b) => width(b) - width(a) || b.bytes - a.bytes);
const packages = targets.map((target, t) => {
  const part = kept.find((it) => it.own === t);
  return { short: target.name, kind: target.kind, target: t, part: part ? part.p : -1, modules: part ? part.modules : [] };
});
for (const [k, part] of shared.entries()) {
  packages.push({ short: `shared-${String(k + 1).padStart(2, "0")}`, kind: "shared", target: -1, part: part.p, modules: part.modules });
}
const UMBRELLA = packages.length;
packages.push({ short: "", kind: "umbrella", target: -1, part: -1, modules: extras });
const packageOfPart = new Map(packages.filter((it) => it.part >= 0).map((it) => [it.part, packages.indexOf(it)]));
const packageOf = new Int32Array(N);
for (let m = 0; m < N; m++) packageOf[m] = partOf[m] < 0 ? UMBRELLA : packageOfPart.get(partOf[m]);
// What a package needs: the packages of what its modules import. A target's package also
// needs every package that has a module of the target's (its own may hold none of them), and
// the umbrella needs every target.
const direct = packages.map(() => new Set());
for (let m = 0; m < N; m++) {
  for (const i of imports[m]) if (packageOf[i] !== packageOf[m]) direct[packageOf[m]].add(packageOf[i]);
  eachTarget(low[m], high[m], (t) => packageOf[m] !== t && direct[t].add(packageOf[m]));
}
for (let t = 0; t < T; t++) direct[UMBRELLA].add(t);
const reach = packages.map(() => undefined);
const visiting = new Set();
function reachOf(p) {
  if (reach[p]) return reach[p];
  if (visiting.has(p)) throw new Error(`the packages have a cycle through ${packages[p].short}`);
  visiting.add(p);
  const set = new Set([p]);
  for (const q of direct[p]) for (const r of reachOf(q)) set.add(r);
  visiting.delete(p);
  return (reach[p] = set);
}
packages.forEach((_, p) => reachOf(p));
// package.json lists a need only if no other need brings it.
const listed = packages.map((_, p) => [...direct[p]].filter((q) => ![...direct[p]].some((r) => r !== q && reach[r].has(q))));
const ownBytes = packages.map((it) => sum(it.modules));
const bytesOfAll = (set) => [...set].reduce((k, q) => k + ownBytes[q], 0);
const installBytes = packages.map((_, p) => bytesOfAll(reach[p]));

// ---------------------------------------------------------------- report
const pad = (s, k) => String(s).padEnd(k);
const lead = (s, k) => String(s).padStart(k);
const percent = (part, of) => `${Math.round((100 * part) / of)}%`;
console.log(
  `${N} modules, ${mb(total)} MB. ${T} targets (${targets.filter((it) => it.kind === "area").length} areas, ` +
    `${targets.filter((it) => it.kind === "set").length} instance sets) need them in ${groups} different sets; ` +
    `merged into ${kept.length} packages (${shared.length} shared) and the umbrella.`,
);
console.log("\n" + pad("package", 24) + lead("modules", 8) + lead("MB", 7) + lead("install", 9) + lead("of all", 8) + lead("floor", 8) + lead("over", 7) + "  needs");
for (const [p, it] of packages.entries()) {
  const isTarget = it.target >= 0;
  console.log(
    pad(it.short || "(umbrella)", 24) +
      lead(it.modules.length, 8) +
      lead(mb(ownBytes[p]), 7) +
      lead(mb(installBytes[p]), 9) +
      lead(percent(installBytes[p], total), 8) +
      lead(isTarget ? mb(floor[it.target]) : "", 8) +
      lead(isTarget ? percent(installBytes[p] - asked[it.target], asked[it.target]) : "", 7) +
      `  ${listed[p].length > 8 ? `${listed[p].length} packages` : listed[p].map((q) => packages[q].short).join(" ")}`,
  );
}
console.log(
  "\ninstall: the package with all that it needs. floor: what the target's own modules need, module by" +
    "\nmodule; no split installs less. over: what the install has beyond the floor and the helper modules" +
    "\nthat were given to the target.",
);
console.log(`\n${extras.length} modules (${mb(sum(extras))} MB) that no target needs or has all the imports of stay in the umbrella.`);

// Each of upstream's example files, and the cheapest area with an instance set that has all it imports.
const clients = Object.entries(graph.clients || {});
if (clients.length) {
  console.log("\n" + pad("example file", 16) + lead("uses MB", 9) + "  " + pad("the cheapest install that has it all", 46) + lead("MB", 8) + lead("of all", 8));
  const areasAndNone = [-1, ...targets.keys()].filter((t) => t < 0 || targets[t].kind === "area");
  const setsAndNone = [-1, ...targets.keys()].filter((t) => t < 0 || targets[t].kind === "set");
  for (const [name, list] of clients) {
    const seen = closureOf(list.map((m) => id.get(m)).filter((m) => m !== undefined));
    const used = new Set(members(seen).map((m) => packageOf[m]));
    let best;
    for (const a of areasAndNone) {
      for (const s of setsAndNone) {
        if (a < 0 && s < 0) continue;
        const both = new Set([...(a < 0 ? [] : reach[a]), ...(s < 0 ? [] : reach[s])]);
        if (![...used].every((p) => both.has(p))) continue;
        const size = bytesOfAll(both);
        if (!best || size < best.size) best = { size, label: [a, s].filter((t) => t >= 0).map((t) => targets[t].name).join(" + ") };
      }
    }
    console.log(
      pad(name, 16) + lead(mb(sum(members(seen))), 9) + "  " + pad(best ? best.label : "(the umbrella)", 46) +
        lead(mb(best ? best.size : total), 8) + lead(percent(best ? best.size : total, total), 8),
    );
  }
}

const scoped = (short) => `${config.scope}/${config.prefix}${short ? `-${short}` : ""}`;
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(
  out,
  JSON.stringify(
    {
      src: graph.src,
      totalBytes: total,
      umbrella: scoped(""),
      packages: packages.map((it, p) => ({
        name: scoped(it.short),
        kind: it.kind,
        bytes: ownBytes[p],
        installBytes: installBytes[p],
        needs: listed[p].map((q) => scoped(packages[q].short)),
        modules: it.modules.map((m) => names[m]).sort(),
      })),
    },
    null,
    1,
  ) + "\n",
);
console.log(`\n-> ${out}`);
