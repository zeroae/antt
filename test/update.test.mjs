// Tests scripts/update.mjs against a stand-in for upstream: a git repository in a temporary folder.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let tmp;
let upstream;

function git(...args) {
  return execFileSync("git", ["-C", upstream, "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], {
    encoding: "utf8",
  }).trim();
}

// Writes `file` in the stand-in upstream, commits it, and returns the commit.
function commit(file, text) {
  fs.mkdirSync(path.dirname(path.join(upstream, file)), { recursive: true });
  fs.writeFileSync(path.join(upstream, file), text);
  git("add", "-A");
  git("commit", "-q", "-m", `change ${file}`);
  return git("rev-parse", "HEAD");
}

// A pin file as upstream.json has it, with its own line layout.
function pinFile(at) {
  const file = path.join(tmp, `pin-${fs.readdirSync(tmp).length}.json`);
  fs.writeFileSync(
    file,
    `{\n  "repository": "file://${upstream}",\n  "commit": "${at}",\n  "folder": "antt",\n  "platforms": {\n    "linux-x64": { "os": "linux" }\n  }\n}\n`,
  );
  return file;
}

function update(file) {
  return spawnSync(process.execPath, [path.join(ROOT, "scripts", "update.mjs"), "--pin", file], { encoding: "utf8" });
}

describe("scripts/update.mjs", () => {
  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antt-update-"));
    upstream = path.join(tmp, "upstream");
    fs.mkdirSync(upstream);
    git("init", "-q", "-b", "main");
    // What github.com allows: a fetch of any commit by its name, without its files.
    git("config", "uploadpack.allowAnySHA1InWant", "true");
    git("config", "uploadpack.allowFilter", "true");
  });
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test("a new upstream commit that changes the folder becomes the pin, and the rest of the file stays", () => {
    const old = commit("antt/lib/A.antt", "one\n");
    const head = commit("antt/lib/A.antt", "two\n");
    const file = pinFile(old);
    const before = fs.readFileSync(file, "utf8");
    const run = update(file);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(fs.readFileSync(file, "utf8"), before.replace(old, head));
    assert.match(run.stdout, new RegExp(`${old.slice(0, 12)}.*${head.slice(0, 12)}`));
  });

  test("a pin at upstream's newest commit is left as it is", () => {
    const head = commit("antt/lib/A.antt", "three\n");
    const file = pinFile(head);
    const before = fs.readFileSync(file, "utf8");
    const stamp = fs.statSync(file).mtimeMs;
    const run = update(file);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(fs.readFileSync(file, "utf8"), before);
    assert.equal(fs.statSync(file).mtimeMs, stamp, "the file is not written again");
    assert.match(run.stdout, /up to date/);
  });

  test("a new upstream commit that leaves the folder alone does not move the pin", () => {
    const old = git("rev-parse", "HEAD");
    const head = commit("rattle/README.md", "not AnTT\n");
    const file = pinFile(old);
    const before = fs.readFileSync(file, "utf8");
    const run = update(file);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(fs.readFileSync(file, "utf8"), before);
    assert.match(run.stdout, new RegExp(`antt/ is the same at ${head.slice(0, 12)}`));
  });
});
