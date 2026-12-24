#!/usr/bin/env node
// PROTOTYPE, throwaway. See README.md in this folder.
//
// What the launcher of @zeroae/antt would do for a library that comes as slices in several npm
// packages: it puts the installed slices together as one library folder in the project.
//
//   node overlay.mjs [PROJECT]        PROJECT is the folder with node_modules; default: this one
//
// Writes PROJECT/.antt/sliced/<library>/, and the library's mounts in PROJECT/antt-project.json
// if that file is there. Run it again after each `npm install`.
//
// The folder it writes is a library as AnTT wants one:
//   antt-project.json   the library's own, with mounts that lead to this machine's folders
//   src/A/B.antt        a link to the file in the slice that has it (AnTT takes links to files, not to folders)
//   src/A.antt          a parent file. It lists with `pub mod` the children that are installed, and
//                       no others, since AnTT refuses a `pub mod` line whose child has no file.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CHILD = /^pub mod (\S+)\n/gm;
const PROJECT_FILE = "antt-project.json";
const posix = (file) => file.split(path.sep).join("/");

// Every package in `nodeModules` whose package.json has the key `antt`, by its real folder.
function anttPackages(nodeModules) {
  const found = [];
  for (const entry of fs.readdirSync(nodeModules).sort()) {
    if (entry.startsWith(".")) continue;
    const top = path.join(nodeModules, entry);
    const dirs = entry.startsWith("@") ? fs.readdirSync(top).sort().map((it) => path.join(top, it)) : [top];
    for (const dir of dirs) {
      let manifest;
      try {
        manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      } catch {
        continue;
      }
      if (manifest.antt?.format === 1) found.push({ dir: fs.realpathSync(dir), manifest });
    }
  }
  return found;
}

// Calls `each` with the path below `top`, as A/B.antt, of every file under it.
function walk(top, each, below = "") {
  for (const entry of fs.readdirSync(path.join(top, below), { withFileTypes: true })) {
    const rel = below ? `${below}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(top, each, rel);
    else each(rel);
  }
}

function link(target, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.symlinkSync(path.relative(path.dirname(file), target), file);
}

export function overlay(projectDir) {
  projectDir = path.resolve(projectDir);
  const packages = anttPackages(path.join(projectDir, "node_modules"));
  const projectFile = path.join(projectDir, PROJECT_FILE);
  const project = fs.existsSync(projectFile) ? JSON.parse(fs.readFileSync(projectFile, "utf8")) : undefined;
  // The standard library that the project uses; a library and what it mounts must use the same one.
  const std = fs.realpathSync(path.resolve(projectDir, project?.mounts?.std || "node_modules/@zeroae/antt/lib"));
  const report = [];

  for (const base of packages) {
    for (const [library, def] of Object.entries(base.manifest.antt.sliced || {})) {
      const slices = packages.filter((it) => it.manifest.antt.slice?.of === library);
      if (slices.length === 0) continue;
      const out = path.join(projectDir, ".antt", "sliced", library);
      const skeleton = path.join(base.dir, def.skeleton);
      const place = (to) => (to.startsWith("base:") ? path.join(base.dir, to.slice(5)) : path.join(std, to.slice(4)));

      // Where each installed module file is.
      const files = new Map();
      for (const slice of slices) {
        const src = path.join(slice.dir, slice.manifest.antt.slice.src);
        if (!fs.existsSync(src)) continue; // a package that only brings others has no file of its own
        walk(src, (rel) => {
          if (files.has(rel)) throw new Error(`${rel} is in two slices: ${files.get(rel)} and ${src}`);
          files.set(rel, path.join(src, rel));
        });
      }
      // The parent files: those that lead to them, up to the root, and those among them, which
      // may list children that are not installed. The skeleton has a file for each parent.
      const parents = new Set(["Lib.antt"]);
      for (const rel of files.keys()) {
        if (fs.existsSync(path.join(skeleton, rel))) parents.add(rel);
        for (let dir = path.posix.dirname(rel); dir !== "."; dir = path.posix.dirname(dir)) parents.add(`${dir}.antt`);
      }

      fs.rmSync(out, { recursive: true, force: true });
      fs.mkdirSync(path.join(projectDir, ".antt"), { recursive: true });
      const ignore = path.join(projectDir, ".antt", ".gitignore");
      if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n");

      const count = { linked: 0, parentsLinked: 0, parentsWritten: 0, fromSkeleton: 0 };
      for (const [rel, file] of files) {
        if (parents.has(rel)) continue;
        link(file, path.join(out, "src", rel));
        count.linked += 1;
      }
      for (const rel of parents) {
        // A parent with text of its own is a module of some slice. If that slice is not installed,
        // nothing installed needs that text, and the base package's list of its children stands in.
        const source = files.get(rel) || path.join(skeleton, rel);
        const folder = rel === "Lib.antt" ? "" : `${rel.slice(0, -".antt".length)}/`;
        const text = fs.readFileSync(source, "utf8");
        const kept = text.replace(CHILD, (line, child) => (files.has(`${folder}${child}.antt`) || parents.has(`${folder}${child}.antt`) ? line : ""));
        const target = path.join(out, "src", rel);
        if (!files.has(rel)) count.fromSkeleton += 1;
        if (kept === text) {
          link(source, target);
          count.parentsLinked += 1;
        } else {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, kept);
          count.parentsWritten += 1;
        }
      }
      // What the library has under src that is no module (license files), where its folder is there.
      walk(skeleton, (rel) => {
        if (rel.endsWith(".antt") || !fs.existsSync(path.join(out, "src", path.dirname(rel)))) return;
        link(path.join(skeleton, rel), path.join(out, "src", rel));
      });

      const mounts = Object.fromEntries(Object.entries(def.mounts).map(([name, to]) => [name, posix(path.relative(out, place(to)))]));
      fs.writeFileSync(
        path.join(out, PROJECT_FILE),
        JSON.stringify({ name: library, mounts, "native-extensions": def["native-extensions"], axioms: def.axioms }, null, 2) + "\n",
      );
      const installed = Object.fromEntries(slices.map((it) => [it.manifest.name, it.manifest.version]));
      fs.writeFileSync(path.join(out, "slices.json"), JSON.stringify({ library, base: base.manifest.name, slices: installed, ...count }, null, 2) + "\n");

      // The project mounts the library, and by upstream's own example also all that the library mounts.
      if (project) {
        const inProject = (dir) => {
          const rel = posix(path.relative(projectDir, dir));
          return rel.startsWith("..") ? posix(dir) : rel;
        };
        project.mounts = { ...project.mounts, [library]: `.antt/sliced/${library}` };
        for (const [name, to] of Object.entries(def.mounts)) {
          if (project.mounts[name] !== undefined) continue;
          project.mounts[name] = to.startsWith("std:") && project.mounts.std ? posix(path.join(project.mounts.std, to.slice(4))) : inProject(place(to));
        }
        project["native-extensions"] = [...new Set([...(project["native-extensions"] || []), ...def["native-extensions"]])];
        project.axioms = [...new Set([...(project.axioms || []), ...def.axioms])];
      }
      report.push({ library, folder: out, slices: slices.length, ...count });
    }
  }
  if (project) fs.writeFileSync(projectFile, JSON.stringify(project, null, 2) + "\n");
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = overlay(process.argv[2] || ".");
  if (report.length === 0) console.log("no slice of a library is installed here");
  for (const it of report) {
    console.log(
      `${it.library}: ${it.slices} slices as one library at ${it.folder}\n` +
        `  ${it.linked} modules linked; ${it.parentsLinked + it.parentsWritten} parent files, ` +
        `${it.fromSkeleton} from the base package's skeleton, ${it.parentsWritten} written with a shorter list of children`,
    );
  }
}
