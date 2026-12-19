#!/usr/bin/env node
// Moves upstream.json's pin to upstream's newest commit.
//
//   node scripts/update.mjs [--pin upstream.json]
//
// Rewrites the pin file's "commit" and nothing else in it. A newer commit that leaves the
// pinned folder as it was does not move the pin, since the packages would come out the same.
// Exit status 0 whether or not the file changed: `git diff --quiet upstream.json` tells which.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function die(message) {
  console.error(`update: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
let file = path.join(ROOT, "upstream.json");
if (args.length === 2 && args[0] === "--pin") file = path.resolve(args[1]);
else if (args.length) die("usage: node scripts/update.mjs [--pin upstream.json]");

const text = fs.readFileSync(file, "utf8");
const { repository, commit, folder } = JSON.parse(text);

function git(...gitArgs) {
  return execFileSync("git", gitArgs, { encoding: "utf8" }).trim();
}

const head = git("ls-remote", repository, "HEAD").split(/\s/)[0];
if (!/^[0-9a-f]{40}$/.test(head)) die(`${repository} names no HEAD commit`);
if (head === commit) {
  console.log(`${path.basename(file)}: up to date at ${commit.slice(0, 12)}`);
  process.exit(0);
}

// The folder's tree at each commit, fetched without the files themselves.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "antt-update-"));
let same;
try {
  git("init", "-q", "--bare", scratch);
  git("-C", scratch, "fetch", "-q", "--depth", "1", "--filter=blob:none", repository, commit, head);
  same = git("-C", scratch, "rev-parse", `${commit}:${folder}`) === git("-C", scratch, "rev-parse", `${head}:${folder}`);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
if (same) {
  console.log(`${path.basename(file)}: stays at ${commit.slice(0, 12)}, since ${folder}/ is the same at ${head.slice(0, 12)}`);
  process.exit(0);
}

fs.writeFileSync(file, text.replace(`"${commit}"`, `"${head}"`));
console.log(`${path.basename(file)}: ${commit.slice(0, 12)} -> ${head.slice(0, 12)}`);
