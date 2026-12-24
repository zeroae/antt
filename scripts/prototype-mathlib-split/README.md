# PROTOTYPE: AnTT's Mathlib port as npm packages, split by area

Throwaway code that answers one question. Nothing here is built, tested or published by the release, and nothing in `packages/` or `scripts/` uses it.

## The question

Upstream's Mathlib port (`anthropics/rattle`, `antt/mathlib`) is 11,156 modules and 335 MB of text. Can this repo publish it to npm as packages by area, so that

- `npm install @zeroae/antt-mathlib` brings every package,
- the packages' dependencies on each other resolve with plain `npm install`, and
- a project that wants one area, such as probability, names that package and gets what it needs, and no more than that?

## The answer

Yes, with one change to the shape, and a smaller saving than the folder sizes suggest.

**The change of shape.** One package for each top-level folder cannot work. Of the 43 folders, 35 import each other in one cycle, so each of those packages would depend on the other 34 and every install would be the whole library. Module by module the library has no cycle, so the split is made there:

- 27 **area** packages, one for each folder (`Base`, `Core`, `Batteries`, `Aesop` and `Lean` are one, `core`). An area's package holds the modules that this area alone needs.
- 12 **instance set** packages, one for each set of upstream's `GUIDE.md` (`all-measure`, `real-analysis`, ...).
- 24 **shared** packages, `shared-01` to `shared-24`, with the modules that several areas need. Areas depend on them, and they depend on each other without a cycle. Nobody names them.
- `@zeroae/antt-mathlib-base`: what is no module (the project file, the library `coded`, the guides, the licenses, and the parent files that only list their children).
- `@zeroae/antt-mathlib`, the umbrella: depends on all 39 areas and sets, and holds the 361 modules that no area or set needs (358 of them under `Names`).

That is 65 packages. The largest is 7.4 MB packed, 38 MB unpacked. All of them together are 60.2 MB packed, 337 MB unpacked.

**The saving.** Mathematics rests on itself: what the `Probability` folder imports, module by module, is 140 MB, 42% of the library, and no split installs less than that.

| `npm install @zeroae/antt-mathlib-…` | packages | download | on disk | of the whole |
|---|---|---|---|---|
| `core` | 3 | 1.8 MB | 9 MB | 3% |
| `all-algebra` | 4 | 7.7 MB | 42 MB | 12% |
| `all-rings` | 8 | 22.2 MB | 118 MB | 35% |
| `real-analysis` | 11 | 29.2 MB | 156 MB | 46% |
| `category-theory` | 12 | 31.4 MB | 181 MB | 54% |
| `probability` | 14 | 33.0 MB | 182 MB | 54% |
| `probability` and `all-measure` | 22 | 39.1 MB | 214 MB | 63% |
| (the umbrella) | 65 | 60.2 MB | 337 MB | 100% |

Over upstream's 38 example files, the cheapest install that has all that a file imports is 152 MB on average, where the files themselves need 112 MB and the whole is 335 MB.

**It checks.** Each run below is a new project, `npm install` from a local registry, then `antt check --no-cache`:

| installed | upstream's example | antt's verdict |
|---|---|---|
| `all-algebra` | `Start.antt` | accepted: 2 declarations, 600 modules of the library elaborated, 10 s |
| `all-categories` | `Categories.antt` | accepted: 10 declarations, 1,408 modules, 81 s |
| `all-rings` | `Algebra.antt` | accepted: 19 declarations, 2,869 modules, 73 s |
| `probability`, `all-measure` | `Probability.antt` (martingales, filtrations, kernels) | accepted: 24 declarations, 5,187 modules, 137 s |
| the umbrella | `Probability.antt`, as a control | accepted: the same 24 declarations and 5,187 modules, 138 s |

The times are with 8 threads on a machine that was busy with other work. The control says that the part of the library that `probability` installs is checked as the whole library is: antt elaborates the same modules, and its native code answers in the same 320,189 kernel items.

With the umbrella installed, the library that the project sees is upstream's `src` file for file: 11,160 files the same, none differ, none missing, none added.

## Run it

Needs Node, npm, a checkout of `anthropics/rattle` at the commit of `upstream.json`, and a build of this repo (`dist/antt` and `dist/antt-<platform>`).

```sh
scripts/prototype-mathlib-split/build.sh <rattle>/antt/mathlib <this repo's dist>     # 40 s
node scripts/prototype-mathlib-split/demo.mjs --mathlib <rattle>/antt/mathlib --install all-algebra --example Start
node scripts/prototype-mathlib-split/demo.mjs --mathlib <rattle>/antt/mathlib --install probability,all-measure --example Probability
node scripts/prototype-mathlib-split/demo.mjs --mathlib <rattle>/antt/mathlib --install all --compare
```

Everything is written under `work/mathlib-split/`, which git ignores. The demo's projects stay in `work/mathlib-split/demo/` to look at. Nothing is published: the registry is a process on `127.0.0.1` that lives as long as the demo.

| file | what it does |
|---|---|
| `graph.mjs` | Reads every module and writes which module imports which. A port of the rules of upstream's `tools/reach.py`. |
| `verify-graph.py` | Compares that with `reach.py` itself, module by module: 11,156 compared, 0 differ. |
| `split.json` | The knobs: which folders are one area, which are no area, the instance sets, and how many shared packages. |
| `plan.mjs` | Puts each module in one package and prints the table of installs. |
| `verify-closed.mjs` | For each package with all that it depends on: does any import lead outside? 64 packages, 0 do. |
| `assemble.mjs` | Writes the package folders. |
| `pack.mjs` | Runs `npm pack` on each, as a publish would. |
| `registry.mjs` | Serves the tarballs to `npm install` on this machine. |
| `overlay.mjs` | Stands for the launcher: puts the installed packages together as the one library `mathlib` in a project. |
| `demo.mjs` | A project from nothing: install, put together, check. |

## How it works

**The plan.** A *target* is an area or an instance set. For each target the planner takes all that its modules import, directly or not. A module that one target alone needs goes in that target's package. The others are grouped by the set of targets that need them (1,134 different sets), and the groups are merged until 24 are left. A merge costs the bytes that it makes targets install without need, squared for each target, so that no target carries most of the excess. A group may only be merged where no cycle follows.

More shared packages buy little after 24:

| shared packages | packages in all | mean install of a target | largest package |
|---|---|---|---|
| 6 | 47 | 167 MB | 85 MB |
| 12 | 53 | 153 MB | 69 MB |
| 24 | 65 | 139 MB | 38 MB |
| 36 | 77 | 134 MB | 37 MB |
| 48 | 89 | 130 MB | 37 MB |
| (no split installs less) | | 104 MB | |

**A package is a slice of one library.** Each module keeps upstream's name, `mathlib.Area.Module`, and its path under `src/`. A package's `package.json` says `"antt": {"slice": {"of": "mathlib", "src": "src"}}`. A slice alone is no AnTT library, since AnTT wants one folder for a library.

**The launcher puts the slices together.** In the project it makes `.antt/sliced/mathlib/`, a library folder that git ignores: a link for each module file to the package that has it, the library's project file, and the parent files. A parent file lists only the children that are installed, since AnTT refuses a `pub mod` line whose child has no file. With every package installed, no line is dropped, and the folder is upstream's `src`. AnTT takes links to files under `src`, and refuses links to folders.

## Parts to keep, and scaffolding

Keep:

- The shape: areas and instance sets as leaf packages over shared packages, a base package, and an umbrella that depends on every leaf.
- A package as a slice of the one library, with upstream's module names untouched, and the launcher putting the installed slices together. `overlay.mjs` is the whole of that logic, and belongs in `packages/antt/bin/` beside the links that `antt init` makes.
- The import graph by `reach.py`'s rules, and `verify-graph.py`, which holds it to `reach.py` when upstream moves.
- The planner's rule: group modules by who needs them, then merge by squared excess without a cycle.
- Three checks as the release's tests: every install is closed under imports (`verify-closed.mjs`); the umbrella's library is upstream's `src` (`demo.mjs --compare`); an example checks against a partial install.

Scaffolding:

- `registry.mjs`, `pack.mjs`'s restamping of an older `dist`, `demo.mjs`, `build.sh`, and everything under `work/`.
- The key names `slice`, `sliced` and `skeleton`, the folder `.antt/sliced`, and the names `shared-NN`.
- `overlay.mjs` as a command of its own. The launcher would do it in `antt init`, and again when the installed packages change.

## Not shown, and open

- Four of upstream's 38 examples were checked against a partial install. That every install is closed under imports was checked for all 64 packages, but against the graph, which is `reach.py`'s reading of the text and not AnTT's.
- `overlay.mjs` finds packages in the project's own `node_modules`. pnpm, and npm's linked layout, keep a package's dependencies elsewhere; the launcher has to follow each package's dependencies.
- Links to files need a right that Windows gives only in developer mode. Copies or hard links would do there.
- The shared packages have no meaning of their own, and their contents move when upstream moves. Each release pins all 65 to one version, so a release is consistent, but nobody can depend on `shared-07` by name.
- 65 packages each need npm's trusted publishing set up once, by hand, after a first publish.
- An area's package does not bring an instance set. A project that uses `probability` installs `all-measure` too, as upstream's example does. An area could name its usual set as a dependency.
- Whether one package, 60 MB to download, is the better trade is not a question this prototype answers.
