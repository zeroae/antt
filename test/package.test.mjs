// Tests the packages as npm would install them: `npm pack` each folder of dist/, unpack the
// tarballs into a node_modules tree, and run the launcher from there.
// Needs `npm run assemble` with a --binary for this machine's platform first.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { DIST, PLATFORM, ROOT, install, skip } from "./installed.mjs";

let tmp;
let globalHome; // @zeroae/antt installed outside any project
let cache;

function antt(home, args, options = {}) {
  return spawnSync(process.execPath, [path.join(home, "bin", "antt.js"), ...args], {
    encoding: "utf8",
    env: { ...process.env, ANTT_CACHE_DIR: cache, TERM: "dumb", ...options.env },
    cwd: options.cwd,
  });
}

function project(name = "work") {
  const dir = path.join(tmp, `${name}-${fs.readdirSync(tmp).length}`);
  fs.mkdirSync(dir);
  return dir;
}

const LINKED = { std: ".antt/lib", native: ".antt/lib/native" };
const linkOf = (dir) => path.join(dir, ".antt", "lib");
const write = (dir, name, mounts) => {
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "antt-project.json"), JSON.stringify({ name, mounts, "native-extensions": ["nat"] }));
  fs.writeFileSync(path.join(dir, "src", "Lib.antt"), "from std.Path use refl, ◌≡◌\n\npub same : (A : Type 0) → A ≡ A\nsame A = refl\n");
};

const WORKED = `from Prim.Native.Nat use suc, zero, ℕ, ◌+◌
from std.List use List, [], ◌++◌, ◌∷◌
from std.Path use refl, ◌≡◌

sum : List ℕ → ℕ
sum = elim [ [] ↦ 0 | x ∷ (r → ih) ↦ x + ih ]

two : sum [ 1, 1 ] ≡ 2
unfolding sum
two = refl

todo : (a b : ℕ) → a ≡ b → a + a ≡ b + b
todo a b p = rw p ?rest
`;

describe("@zeroae/antt", { skip }, () => {
  before(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "antt-test-"))); // macOS keeps its temporary folder behind a link
    cache = path.join(tmp, "cache");
    const prefix = path.join(tmp, "global");
    globalHome = install(tmp, prefix, "antt");
    install(tmp, prefix, `antt-${PLATFORM}`);
  });
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test("the tarball holds the library, the docs and the license files, and no link", () => {
    for (const file of ["lib/src/List.antt", "lib/native/src/List.antt", "lib/native/antt-project.json", "docs/primer.md",
      "docs/primer/src/Snippets.antt", "LICENSE", "NOTICE", "NOTICE.md", "third_party/lean4/LICENSE", "UPSTREAM.json"]) {
      assert.ok(fs.statSync(path.join(globalHome, file)).isFile(), file);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(globalHome, "package.json"), "utf8"));
    const pinned = JSON.parse(fs.readFileSync(path.join(ROOT, "upstream.json"), "utf8")).commit;
    assert.equal(manifest.upstream.commit, pinned);
    assert.ok(manifest.description.includes(`anthropics/rattle@${pinned.slice(0, 7)}`), manifest.description);
    const entries = fs.readdirSync(globalHome, { withFileTypes: true, recursive: true });
    assert.deepEqual(entries.filter((e) => e.isSymbolicLink()).map((e) => e.name), []);
  });

  test("other arguments go to the executable, and its exit status comes back", () => {
    const version = antt(globalHome, ["--version"]);
    assert.equal(version.status, 0);
    assert.match(version.stdout, /^antt \d/);
    const wrong = antt(globalHome, ["check", "/no/such/file.antt"]);
    assert.equal(wrong.status, 2);
  });

  test("home prints the package's folders", () => {
    assert.equal(antt(globalHome, ["home"]).stdout.trim(), globalHome);
    assert.equal(antt(globalHome, ["home", "lib"]).stdout.trim(), path.join(globalHome, "lib"));
    assert.equal(antt(globalHome, ["home", "docs"]).stdout.trim(), path.join(globalHome, "docs"));
    assert.equal(antt(globalHome, ["home", "nowhere"]).status, 2);
    assert.equal(antt(globalHome, ["home", "constructor"]).status, 2);
  });

  test("init starts a project that checks, with the library mounted through a link that git ignores", () => {
    const dir = project("demo");
    const made = antt(globalHome, ["init", "demo"], { cwd: dir });
    assert.equal(made.status, 0, made.stderr);
    const file = JSON.parse(fs.readFileSync(path.join(dir, "antt-project.json"), "utf8"));
    assert.deepEqual(file, {
      name: "demo",
      mounts: LINKED,
      "native-extensions": ["nat"],
    });
    assert.equal(fs.readlinkSync(linkOf(dir)), path.join(globalHome, "lib"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    const seen = execFileSync("git", ["status", "--porcelain", "-uall"], { cwd: dir, encoding: "utf8" });
    assert.deepEqual(seen.trim().split("\n").sort(), ["?? antt-project.json", "?? src/Lib.antt"]);
    assert.equal(antt(globalHome, ["check", "src"], { cwd: dir }).status, 0);

    fs.writeFileSync(path.join(dir, "src", "Lib.antt"), "pub mod Foo\n");
    fs.writeFileSync(path.join(dir, "src", "Foo.antt"), WORKED);
    const holes = antt(globalHome, ["check", "--allow-holes", "src/Foo.antt"], { cwd: dir });
    assert.equal(holes.status, 0, holes.stdout + holes.stderr);
    assert.match(holes.stdout + holes.stderr, /⊢ b \+ b ≡ b \+ b/);
    assert.equal(antt(globalHome, ["check", "src"], { cwd: dir }).status, 1, "a hole is refused without --allow-holes");
  });

  test("init takes the folder's name, made fit for a library", () => {
    const dir = path.join(tmp, "my-proofs");
    fs.mkdirSync(dir);
    assert.equal(antt(globalHome, ["init"], { cwd: dir }).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "antt-project.json"), "utf8")).name, "my_proofs");
    assert.equal(antt(globalHome, ["init", "not a name"], { cwd: project() }).status, 2);
  });

  test("init mounts by relative path when the package is installed in the project", () => {
    const dir = project("local");
    const localHome = install(tmp, dir, "antt");
    install(tmp, dir, `antt-${PLATFORM}`);
    assert.equal(antt(localHome, ["init", "local"], { cwd: dir }).status, 0);
    const file = JSON.parse(fs.readFileSync(path.join(dir, "antt-project.json"), "utf8"));
    assert.deepEqual(file.mounts, { std: "node_modules/@zeroae/antt/lib", native: "node_modules/@zeroae/antt/lib/native" });
    assert.equal(antt(localHome, ["check", "src"], { cwd: dir }).status, 0);
    assert.ok(!fs.existsSync(path.join(dir, ".antt")), "a local install needs no link");
  });

  test("a command makes the link of a fresh clone, from any folder", () => {
    const dir = project("clone");
    write(dir, "clone", LINKED);
    const inside = antt(globalHome, ["check", "Lib.antt"], { cwd: path.join(dir, "src") });
    assert.equal(inside.status, 0, inside.stdout + inside.stderr);
    assert.equal(fs.readlinkSync(linkOf(dir)), path.join(globalHome, "lib"));
    fs.rmSync(path.join(dir, ".antt"), { recursive: true });
    const outside = antt(globalHome, ["check", path.join(dir, "src")], { cwd: tmp });
    assert.equal(outside.status, 0, outside.stdout + outside.stderr);
  });

  test("a command points a link at the package that runs", () => {
    const dir = project("moved");
    write(dir, "moved", LINKED);
    fs.mkdirSync(path.join(dir, ".antt"));
    fs.symlinkSync("/gone/lib", linkOf(dir));
    const run = antt(globalHome, ["check", "src"], { cwd: dir });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(fs.readlinkSync(linkOf(dir)), path.join(globalHome, "lib"));
  });

  test("a command makes the links of the projects that a project mounts", () => {
    const dir = project("pair");
    write(path.join(dir, "base"), "base", LINKED);
    write(path.join(dir, "app"), "app", { ...LINKED, base: "../base" });
    fs.writeFileSync(path.join(dir, "app", "src", "Lib.antt"), "from base use same\n");
    const run = antt(globalHome, ["check", "src"], { cwd: path.join(dir, "app") });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(fs.readlinkSync(linkOf(path.join(dir, "base"))), path.join(globalHome, "lib"));
  });

  test("a command adds no link to a project that does not mount one, and leaves what is not its own", () => {
    const plain = project("plain");
    write(plain, "plain", { std: path.join(globalHome, "lib") });
    assert.equal(antt(globalHome, ["check", "src"], { cwd: plain }).status, 0);
    assert.ok(!fs.existsSync(path.join(plain, ".antt")));

    const copied = project("copied");
    write(copied, "copied", LINKED);
    fs.mkdirSync(linkOf(copied), { recursive: true });
    fs.writeFileSync(path.join(linkOf(copied), "mine"), "");
    antt(globalHome, ["check", "src"], { cwd: copied });
    assert.ok(fs.existsSync(path.join(linkOf(copied), "mine")), "a real folder stays");

    const led = project("led");
    const elsewhere = project("elsewhere");
    write(led, "led", LINKED);
    fs.symlinkSync(elsewhere, path.join(led, ".antt"));
    antt(globalHome, ["check", "src"], { cwd: led });
    assert.deepEqual(fs.readdirSync(elsewhere), [], "nothing is written through a .antt that is a link");
  });

  test("init mends the mounts of a project file and keeps the rest", () => {
    const dir = project("stale");
    const stale = { name: "stale", mounts: { std: "/gone/lib", native: "/gone/lib/native", other: "../other" }, axioms: ["Prim.Axiom.lem"] };
    fs.writeFileSync(path.join(dir, "antt-project.json"), JSON.stringify(stale));
    const mended = antt(globalHome, ["init"], { cwd: dir });
    assert.equal(mended.status, 0, mended.stderr);
    const file = JSON.parse(fs.readFileSync(path.join(dir, "antt-project.json"), "utf8"));
    assert.deepEqual(file, { ...stale, mounts: { ...LINKED, other: "../other" } });
    assert.ok(!fs.existsSync(path.join(dir, "src")), "an existing project gets no src/Lib.antt");
    assert.match(antt(globalHome, ["init"], { cwd: dir }).stdout, /right already/);
    assert.equal(antt(globalHome, ["init", "another"], { cwd: dir }).status, 2);
  });

  test("init leaves a project file that is not JSON alone", () => {
    const dir = project("broken");
    fs.writeFileSync(path.join(dir, "antt-project.json"), "{ not json");
    assert.equal(antt(globalHome, ["init"], { cwd: dir }).status, 2);
    assert.equal(fs.readFileSync(path.join(dir, "antt-project.json"), "utf8"), "{ not json");
  });

  test("without the platform's package, the launcher says what to do", () => {
    const dir = project("bare");
    const alone = install(tmp, dir, "antt");
    const run = antt(alone, ["--version"]);
    assert.equal(run.status, 2);
    assert.match(run.stderr, new RegExp(`no antt executable for ${PLATFORM}`));
    assert.match(run.stderr, /ANTT_BINARY/);
    assert.equal(antt(alone, ["home"]).status, 0, "home needs no executable");
    const pointed = antt(alone, ["--version"], { env: { ANTT_BINARY: path.join(DIST, `antt-${PLATFORM}`, "bin", "antt") } });
    assert.equal(pointed.status, 0);
  });

  test("the language server answers through the launcher and reports an open goal", { timeout: 60_000 }, async (t) => {
    const workspace = project("workspace");
    const dir = path.join(workspace, "proofs", "lsp"); // a fresh clone: a project below the workspace, with no link yet
    write(dir, "lsp", LINKED);
    fs.writeFileSync(path.join(dir, "src", "Lib.antt"), "pub mod Foo\n");
    fs.writeFileSync(path.join(dir, "src", "Foo.antt"), WORKED);
    const server = spawn(process.execPath, [path.join(globalHome, "bin", "antt.js"), "lsp", "--stdio"], {
      cwd: workspace,
      env: { ...process.env, ANTT_CACHE_DIR: cache },
    });
    t.after(() => server.kill()); // or a failed assertion would leave it running, and the run with it
    let buffer = Buffer.alloc(0);
    const waiting = [];
    const messages = [];
    server.stdout.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const head = buffer.indexOf("\r\n\r\n");
        if (head < 0) return;
        const length = Number(/content-length: *(\d+)/i.exec(buffer.subarray(0, head).toString())[1]);
        if (buffer.length < head + 4 + length) return;
        const message = JSON.parse(buffer.subarray(head + 4, head + 4 + length).toString());
        buffer = buffer.subarray(head + 4 + length);
        const taker = waiting.findIndex((w) => w.match(message));
        if (taker >= 0) waiting.splice(taker, 1)[0].resolve(message);
        else messages.push(message);
      }
    });
    const send = (message) => {
      const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
      server.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
      server.stdin.write(body);
    };
    const next = (match) => {
      const seen = messages.findIndex(match);
      if (seen >= 0) return Promise.resolve(messages.splice(seen, 1)[0]);
      return new Promise((resolve) => waiting.push({ match, resolve }));
    };
    const uri = `file://${path.join(dir, "src", "Foo.antt")}`;
    send({ id: 1, method: "initialize", params: { processId: process.pid, rootUri: `file://${workspace}`, capabilities: {} } });
    const started = await next((m) => m.id === 1);
    assert.ok(started.result.capabilities.hoverProvider);
    send({ method: "initialized", params: {} });
    send({ method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "antt", version: 1, text: WORKED } } });
    const report = await next((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === uri);
    assert.ok(report.params.diagnostics.some((d) => d.message.includes("⊢ b + b ≡ b + b")), JSON.stringify(report.params.diagnostics));
    send({ id: 2, method: "shutdown" });
    await next((m) => m.id === 2);
    send({ method: "exit" });
    const code = await new Promise((resolve) => server.on("exit", resolve));
    assert.equal(code, 0);
  });

  // Creates a read-only third-party AnTT library npm package under `<prefix>/node_modules/@zeroae/antt-<libName>`.
  function installExtraPkg(prefix, libName, { readOnly = true } = {}) {
    const dir = path.join(prefix, "node_modules", "@zeroae", `antt-${libName}`);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: `@zeroae/antt-${libName}`,
        version: "0.1.0",
        peerDependencies: { "@zeroae/antt": ">=0.0.0" },
        antt: { format: 1, libraries: { [libName]: "." } },
      }),
    );
    fs.writeFileSync(
      path.join(dir, "antt-project.json"),
      JSON.stringify({
        name: libName,
        mounts: { std: "../antt/lib", native: "../antt/lib/native" },
        "native-extensions": ["nat"],
      }),
    );
    fs.writeFileSync(
      path.join(dir, "src", "Lib.antt"),
      "from std.Path use refl, ◌≡◌\n\npub extra_id : (A : Type 0) → A ≡ A\nextra_id A = refl\n",
    );
    if (readOnly) {
      const lock = (p) => {
        if (fs.lstatSync(p).isDirectory()) {
          for (const e of fs.readdirSync(p)) lock(path.join(p, e));
        }
        fs.chmodSync(p, 0o555);
      };
      lock(dir);
    }
    return dir;
  }

  function unlockTree(dir) {
    if (!fs.existsSync(dir)) return;
    fs.chmodSync(dir, 0o755);
    if (fs.lstatSync(dir).isDirectory()) {
      for (const e of fs.readdirSync(dir)) unlockTree(path.join(dir, e));
    }
  }

  test("init mounts locally installed npm AnTT libraries by relative path with zero writes inside node_modules", (t) => {
    const dir = project("pkg-local");
    const localHome = install(tmp, dir, "antt");
    install(tmp, dir, `antt-${PLATFORM}`);
    const extraDir = installExtraPkg(dir, "extra", { readOnly: true });
    t.after(() => unlockTree(extraDir));

    const made = antt(localHome, ["init", "app"], { cwd: dir });
    assert.equal(made.status, 0, made.stderr);
    const file = JSON.parse(fs.readFileSync(path.join(dir, "antt-project.json"), "utf8"));
    assert.deepEqual(file.mounts, {
      std: "node_modules/@zeroae/antt/lib",
      native: "node_modules/@zeroae/antt/lib/native",
      extra: "node_modules/@zeroae/antt-extra",
    });
    assert.ok(!fs.existsSync(path.join(dir, ".antt")), "a local install needs no link");

    fs.writeFileSync(
      path.join(dir, "src", "Lib.antt"),
      "from extra use extra_id\nfrom std.Path use ◌≡◌\n\npub ok : (A : Type 0) → A ≡ A\nok = extra_id\n",
    );
    const checked = antt(localHome, ["check", "src"], { cwd: dir });
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  });

  test("init and check discover packages beside @zeroae/antt (global / npx -p) and link them under .antt/pkg/", (t) => {
    const sharedPrefix = project("npx-shared");
    const sharedHome = install(tmp, sharedPrefix, "antt");
    install(tmp, sharedPrefix, `antt-${PLATFORM}`);
    const extraDir = installExtraPkg(sharedPrefix, "extra", { readOnly: true });
    t.after(() => unlockTree(extraDir));

    const dir = project("npx-app");
    const made = antt(sharedHome, ["init", "npx_app"], { cwd: dir });
    assert.equal(made.status, 0, made.stderr);
    const file = JSON.parse(fs.readFileSync(path.join(dir, "antt-project.json"), "utf8"));
    assert.deepEqual(file.mounts, {
      std: ".antt/lib",
      native: ".antt/lib/native",
      extra: ".antt/pkg/extra",
    });
    assert.equal(fs.readlinkSync(path.join(dir, ".antt", "pkg", "extra")), extraDir);

    fs.writeFileSync(
      path.join(dir, "src", "Lib.antt"),
      "from extra use extra_id\nfrom std.Path use ◌≡◌\n\npub ok : (A : Type 0) → A ≡ A\nok = extra_id\n",
    );
    // Simulate a fresh clone with .antt/ removed, then verify `antt check` recreates both links.
    fs.rmSync(path.join(dir, ".antt"), { recursive: true });
    const checked = antt(sharedHome, ["check", "src"], { cwd: dir });
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
    assert.equal(fs.readlinkSync(path.join(dir, ".antt", "pkg", "extra")), extraDir);

    // Git ignores everything under .antt/, including .antt/pkg/.
    execFileSync("git", ["init", "-q"], { cwd: dir });
    const seen = execFileSync("git", ["status", "--porcelain", "-uall"], { cwd: dir, encoding: "utf8" });
    assert.deepEqual(seen.trim().split("\n").sort(), ["?? antt-project.json", "?? src/Lib.antt"]);
  });

  test("init adds newly installed packages to existing projects without clobbering custom mounts or self-mounting", (t) => {
    const mono = project("mono");
    install(tmp, mono, "antt");
    install(tmp, mono, `antt-${PLATFORM}`);
    const extraDir = installExtraPkg(mono, "extra", { readOnly: true });
    t.after(() => unlockTree(extraDir));

    // Existing project in a monorepo subfolder, run via globalHome: should mount .antt/pkg/extra
    // and point .antt/lib at the monorepo's sibling @zeroae/antt/lib (no duplicate std error).
    write(path.join(mono, "apps", "custom"), "custom", LINKED);
    const sub = path.join(mono, "apps", "svc");
    fs.mkdirSync(path.join(sub, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(sub, "antt-project.json"),
      JSON.stringify({ name: "svc", mounts: { std: "/old", native: "/old/native", custom: "../custom" }, "native-extensions": ["nat"] }),
    );
    const updated = antt(globalHome, ["init"], { cwd: sub });
    assert.equal(updated.status, 0, updated.stderr);
    const file = JSON.parse(fs.readFileSync(path.join(sub, "antt-project.json"), "utf8"));
    assert.deepEqual(file.mounts, {
      std: ".antt/lib",
      native: ".antt/lib/native",
      custom: "../custom",
      extra: ".antt/pkg/extra",
    });
    assert.equal(fs.readlinkSync(linkOf(sub)), path.join(mono, "node_modules", "@zeroae", "antt", "lib"));
    fs.writeFileSync(
      path.join(sub, "src", "Lib.antt"),
      "from extra use extra_id\nfrom std.Path use ◌≡◌\n\npub ok : (A : Type 0) → A ≡ A\nok = extra_id\n",
    );
    const checked = antt(globalHome, ["check", "src"], { cwd: sub });
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);

    // Custom mount with the same name as a discovered package is preserved untouched.
    const fork = path.join(mono, "apps", "fork");
    fs.mkdirSync(fork, { recursive: true });
    fs.writeFileSync(
      path.join(fork, "antt-project.json"),
      JSON.stringify({ name: "fork", mounts: { std: ".antt/lib", native: ".antt/lib/native", extra: "../my-extra" } }),
    );
    assert.equal(antt(globalHome, ["init"], { cwd: fork }).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fork, "antt-project.json"), "utf8")).mounts.extra, "../my-extra");

    // A library never mounts itself when its own name matches a discovered package.
    const selfDir = path.join(mono, "apps", "extra");
    fs.mkdirSync(selfDir, { recursive: true });
    assert.equal(antt(globalHome, ["init", "extra"], { cwd: selfDir }).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(selfDir, "antt-project.json"), "utf8")).mounts.extra, undefined);
  });

  test("launcher leaves a real folder at .antt/pkg/<name> alone", (t) => {
    const sharedPrefix = project("guard-shared");
    const sharedHome = install(tmp, sharedPrefix, "antt");
    install(tmp, sharedPrefix, `antt-${PLATFORM}`);
    const extraDir = installExtraPkg(sharedPrefix, "extra", { readOnly: true });
    t.after(() => unlockTree(extraDir));

    const dir = project("guard-app");
    write(dir, "guard_app", { ...LINKED, extra: ".antt/pkg/extra" });
    fs.mkdirSync(path.join(dir, ".antt", "pkg", "extra"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".antt", "pkg", "extra", "mine"), "");
    antt(sharedHome, ["check", "src"], { cwd: dir });
    assert.ok(fs.existsSync(path.join(dir, ".antt", "pkg", "extra", "mine")), "a real folder under .antt/pkg/ stays");
  });
});
