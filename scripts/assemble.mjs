#!/usr/bin/env node
// Puts the npm packages together under dist/.
//
//   node scripts/assemble.mjs --checkout <a checkout of anthropics/rattle at upstream.json's commit>
//                             [--binary <platform>=<antt executable>]... [--out dist]
//
// dist/antt is @zeroae/antt: the launcher, and AnTT's lib/, docs/ and license files, laid
// out as in upstream's antt/ folder. Each --binary makes dist/antt-<platform>.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const upstream = JSON.parse(fs.readFileSync(path.join(ROOT, "upstream.json"), "utf8"));
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

function die(message) {
  console.error(`assemble: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
let checkout;
let out = path.join(ROOT, "dist");
const binaries = {};
for (let i = 0; i < args.length; i += 2) {
  const value = args[i + 1];
  if (value === undefined) die(`${args[i]} needs a value`);
  if (args[i] === "--checkout") checkout = path.resolve(value);
  else if (args[i] === "--out") out = path.resolve(value);
  else if (args[i] === "--binary") {
    const [platform, file] = value.split("=");
    if (!upstream.platforms[platform] || !file) die(`--binary takes <platform>=<file>, with a platform of upstream.json: ${Object.keys(upstream.platforms).join(", ")}`);
    binaries[platform] = path.resolve(file);
  } else die(`unknown argument ${args[i]}`);
}
if (!checkout) die("--checkout is required");

const antt = path.join(checkout, upstream.folder);
if (!fs.existsSync(path.join(antt, "lib", "antt-project.json"))) die(`${antt} is no AnTT folder`);
let commit = "";
try {
  commit = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
} catch {
  die(`${checkout} is no git checkout, so its commit can't be compared with upstream.json's`);
}
if (commit !== upstream.commit) die(`the checkout is at ${commit}, but upstream.json pins ${upstream.commit}`);

// Upstream keeps ported files under third_party/ and links them into place, so follow links.
// fs.cpSync's `dereference` keeps the links below the top folder on Node 22, hence this walk.
function copyTree(from, to) {
  const stat = fs.statSync(from); // follows a link
  if (!stat.isDirectory()) {
    fs.copyFileSync(from, to);
    fs.chmodSync(to, stat.mode);
    return;
  }
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name));
}

function symlinks(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isSymbolicLink()) found.push(path.join(entry.parentPath, entry.name));
  }
  return found;
}

const LICENSE_FILE = /^(LICEN[CS]E|NOTICE|COPYRIGHT|COPYING)/i;

fs.rmSync(out, { recursive: true, force: true });
const main = path.join(out, "antt");
copyTree(path.join(ROOT, "packages", "antt"), main);
copyTree(path.join(antt, "lib"), path.join(main, "lib"));
copyTree(path.join(antt, "docs"), path.join(main, "docs"));
fs.copyFileSync(path.join(ROOT, "README.md"), path.join(main, "README.md"));
fs.copyFileSync(path.join(antt, "LICENSE"), path.join(main, "LICENSE"));
fs.copyFileSync(path.join(antt, "NOTICE.md"), path.join(main, "NOTICE.md"));
fs.copyFileSync(path.join(checkout, "NOTICE"), path.join(main, "NOTICE"));
// NOTICE.md names each third party's license file by its path under third_party/.
let licenses = 0;
for (const project of fs.readdirSync(path.join(antt, "third_party"), { withFileTypes: true })) {
  if (!project.isDirectory()) continue;
  for (const file of fs.readdirSync(path.join(antt, "third_party", project.name))) {
    if (!LICENSE_FILE.test(file)) continue;
    const to = path.join(main, "third_party", project.name);
    fs.mkdirSync(to, { recursive: true });
    fs.copyFileSync(path.join(antt, "third_party", project.name, file), path.join(to, file));
    licenses += 1;
  }
}
fs.writeFileSync(
  path.join(main, "UPSTREAM.json"),
  JSON.stringify({ repository: upstream.repository, commit: upstream.commit, folder: upstream.folder }, null, 2) + "\n",
);

const manifest = JSON.parse(fs.readFileSync(path.join(main, "package.json"), "utf8"));
manifest.version = version;
// A version can't carry the commit (npm drops "+hash", and "-hash" makes a prerelease), so the manifest does.
manifest.description += ` (anthropics/rattle@${upstream.commit.slice(0, 7)})`;
manifest.upstream = { repository: upstream.repository, commit: upstream.commit };
manifest.optionalDependencies = Object.fromEntries(
  Object.keys(upstream.platforms).map((platform) => [`@zeroae/antt-${platform}`, version]),
);
fs.writeFileSync(path.join(main, "package.json"), JSON.stringify(manifest, null, 2) + "\n");

for (const [platform, file] of Object.entries(binaries)) {
  const { os, cpu } = upstream.platforms[platform];
  const dir = path.join(out, `antt-${platform}`);
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.copyFileSync(file, path.join(dir, "bin", "antt"));
  fs.chmodSync(path.join(dir, "bin", "antt"), 0o755);
  for (const name of ["LICENSE", "NOTICE", "NOTICE.md"]) fs.copyFileSync(path.join(main, name), path.join(dir, name));
  fs.writeFileSync(
    path.join(dir, "README.md"),
    `# @zeroae/antt-${platform}\n\nThe antt executable for ${platform}, built from ${upstream.repository} at ${upstream.commit}. ` +
      "Install [@zeroae/antt](https://www.npmjs.com/package/@zeroae/antt), which picks this package for you.\n\n" +
      "An unofficial build. It is not made, published or supported by Anthropic.\n",
  );
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify(
      {
        name: `@zeroae/antt-${platform}`,
        version,
        description: `The antt executable for ${platform}, built from anthropics/rattle@${upstream.commit.slice(0, 7)}; install @zeroae/antt instead`,
        upstream: manifest.upstream,
        license: "Apache-2.0",
        repository: manifest.repository,
        os: [os],
        cpu: [cpu],
        files: ["bin", "LICENSE", "NOTICE", "NOTICE.md"],
      },
      null,
      2,
    ) + "\n",
  );
}

const links = symlinks(out);
if (links.length) die(`links are left in the packages, which npm would drop:\n${links.join("\n")}`);
console.log(
  `dist: @zeroae/antt ${version} from ${upstream.commit.slice(0, 12)}, with ${licenses} third-party license files` +
    (Object.keys(binaries).length ? `; executables for ${Object.keys(binaries).join(", ")}` : "; no executable"),
);
