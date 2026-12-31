// Tests the packages as npm would install them: `npm pack` each folder of dist/, unpack the
// tarballs into a node_modules tree, and run the launcher from there.
// Needs `npm run assemble` with a --binary for this machine's platform first.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { DIST, PLATFORM, ROOT, install, installLibrary, skip } from "./installed.mjs";

let tmp;
let globalHome; // @zeroae/antt installed outside any project
let cache;

function antt(home, args, options = {}) {
  return spawnSync(process.execPath, [path.join(home, "bin", "antt.js"), ...args], {
    encoding: "utf8",
    env: { ...process.env, ANTT_CACHE_DIR: cache, TERM: "dumb", ...options.env },
    cwd: options.cwd,
    timeout: options.timeout,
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

  test("init mounts locally installed npm AnTT libraries by relative path with zero writes inside node_modules", (t) => {
    const dir = project("pkg-local");
    const localHome = install(tmp, dir, "antt");
    install(tmp, dir, `antt-${PLATFORM}`);
    const extraDir = installLibrary(dir, "extra", { t });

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
    const extraDir = installLibrary(sharedPrefix, "extra", { t });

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
    const extraDir = installLibrary(mono, "extra", { t });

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
    const extraDir = installLibrary(sharedPrefix, "extra", { t });

    const dir = project("guard-app");
    write(dir, "guard_app", { ...LINKED, extra: ".antt/pkg/extra" });
    fs.mkdirSync(path.join(dir, ".antt", "pkg", "extra"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".antt", "pkg", "extra", "mine"), "");
    antt(sharedHome, ["check", "src"], { cwd: dir });
    assert.ok(fs.existsSync(path.join(dir, ".antt", "pkg", "extra", "mine")), "a real folder under .antt/pkg/ stays");
  });

  const USES_EXTRA = "from extra use extra_id\nfrom std.Path use ◌≡◌\n\npub ok : (A : Type 0) → A ≡ A\nok = extra_id\n";
  const mountsOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "antt-project.json"), "utf8")).mounts;
  const stdIn = (prefix) => path.join(prefix, "node_modules", "@zeroae", "antt", "lib");

  // `base` alone needs no particular library; `app` mounts it, and `mid` mounts it beside a package.
  function monorepo(t) {
    const mono = project("graph");
    install(tmp, mono, "antt");
    installLibrary(mono, "extra", { t });
    const [base, mid, app] = ["base", "mid", "deep/app"].map((name) => path.join(mono, name));
    write(base, "base", LINKED);
    write(mid, "mid", { ...LINKED, base: "../base", extra: ".antt/pkg/extra" });
    fs.writeFileSync(path.join(mid, "src", "Lib.antt"), USES_EXTRA);
    write(app, "app", { ...LINKED, mid: "../../mid" });
    return { mono, base, mid, app };
  }

  test("a package that only a mounted project mounts sets the library of the whole graph", (t) => {
    const { mono, base, mid, app } = monorepo(t);
    const checked = antt(globalHome, ["check", "src"], { cwd: app });
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
    for (const dir of [base, mid, app]) assert.equal(fs.readlinkSync(linkOf(dir)), stdIn(mono), dir);
  });

  test("a language server gives projects that share one the same library, in whatever order it finds them", (t) => {
    const { mono, base, mid, app } = monorepo(t);
    antt(globalHome, ["lsp", "--stdio"], { cwd: mono });
    for (const dir of [base, mid, app]) assert.equal(fs.readlinkSync(linkOf(dir)), stdIn(mono), dir);
  });

  test("libraries of one workspace that npm links into node_modules get mounts without a cycle", () => {
    const mono = project("workspace");
    const names = ["one", "two", "three"];
    for (const name of names) {
      const installed = installLibrary(mono, name, { mounts: LINKED });
      fs.mkdirSync(path.join(mono, "packages"), { recursive: true });
      fs.renameSync(installed, path.join(mono, "packages", name));
      fs.symlinkSync(path.join(mono, "packages", name), installed);
    }
    for (const name of names) {
      const made = antt(globalHome, ["init"], { cwd: path.join(mono, "packages", name), timeout: 20_000 });
      assert.equal(made.status, 0, made.stderr);
    }
    for (const name of names) {
      const checked = antt(globalHome, ["check", "src"], { cwd: path.join(mono, "packages", name), timeout: 20_000 });
      assert.equal(checked.status, 0, checked.stdout + checked.stderr);
    }
    // A cycle that someone writes by hand is antt's to report, and does not hang the launcher.
    for (const name of names) {
      write(path.join(mono, "packages", name), name, { ...LINKED, ...Object.fromEntries(names.filter((n) => n !== name).map((n) => [n, `.antt/pkg/${n}`])) });
    }
    const cycle = antt(globalHome, ["check", "src"], { cwd: path.join(mono, "packages", "one"), timeout: 20_000 });
    assert.equal(cycle.status, 2, "it ends");
    assert.match(cycle.stderr, /cycle/);
  });

  test("a package's own copy of the library is found where pnpm keeps it", (t) => {
    const mono = project("pnpm");
    const store = path.join(mono, "node_modules", ".pnpm", "extra@0.1.0");
    install(tmp, store, "antt");
    const extraDir = installLibrary(store, "extra", { t });
    fs.mkdirSync(path.join(mono, "node_modules", "@zeroae"));
    fs.symlinkSync(extraDir, path.join(mono, "node_modules", "@zeroae", "antt-extra"));
    assert.equal(antt(globalHome, ["init", "app"], { cwd: mono }).status, 0);
    fs.writeFileSync(path.join(mono, "src", "Lib.antt"), USES_EXTRA);
    const checked = antt(globalHome, ["check", "src"], { cwd: mono });
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
    assert.equal(fs.readlinkSync(linkOf(mono)), stdIn(store));
  });

  test("init leaves out a package that would make each check fail, and says why", () => {
    const shared = project("two-copies");
    const sharedHome = install(tmp, shared, "antt");
    install(tmp, shared, `antt-${PLATFORM}`);
    installLibrary(shared, "far");
    const dir = project("two-copies-app");
    install(tmp, dir, "antt");
    installLibrary(dir, "extra");
    const linked = installLibrary(dir, "linked", { mounts: LINKED });
    const made = antt(sharedHome, ["init", "app"], { cwd: dir });
    assert.equal(made.status, 0, made.stderr);
    assert.deepEqual(mountsOf(dir), { ...LINKED, extra: "node_modules/@zeroae/antt-extra" });
    assert.match(made.stderr, /left out far .*needs the library at/);
    assert.match(made.stderr, /left out linked .*under \.antt\//);
    fs.writeFileSync(path.join(dir, "src", "Lib.antt"), USES_EXTRA);
    assert.equal(antt(sharedHome, ["check", "src"], { cwd: dir }).status, 0);

    // Mounted by hand it still fails in antt's own words, and nothing is written into the package.
    write(dir, "app", { ...LINKED, linked: "node_modules/@zeroae/antt-linked" });
    assert.match(antt(sharedHome, ["check", "src"], { cwd: dir }).stderr, /cannot mount/);
    assert.ok(!fs.existsSync(path.join(linked, ".antt")));
  });

  test("init finds a library with a hyphen in its name, and keeps a mount chosen among installed packages", () => {
    const dir = project("choice");
    const home = install(tmp, dir, "antt");
    install(tmp, dir, `antt-${PLATFORM}`);
    const sibling = { std: "../@zeroae/antt/lib", native: "../@zeroae/antt/lib/native" }; // as the README says for an unscoped package
    installLibrary(dir, "extra", { npmName: "a-extra", mounts: sibling });
    installLibrary(dir, "extra", { npmName: "b-extra", mounts: sibling });
    installLibrary(dir, "two-words");
    write(dir, "app", { std: "/old", native: "/old/native", extra: "node_modules/b-extra" });
    assert.equal(antt(home, ["init"], { cwd: dir }).status, 0);
    assert.equal(mountsOf(dir).extra, "node_modules/b-extra");
    assert.equal(mountsOf(dir)["two-words"], "node_modules/@zeroae/antt-two-words");
    const checked = antt(home, ["check", "src"], { cwd: dir });
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  });

  test("init drops its own mount of a package that no longer fits", () => {
    const shared = project("refit");
    const sharedHome = install(tmp, shared, "antt");
    install(tmp, shared, `antt-${PLATFORM}`);
    installLibrary(shared, "far");
    const dir = project("refit-app");
    assert.equal(antt(sharedHome, ["init", "app"], { cwd: dir }).status, 0);
    assert.equal(mountsOf(dir).far, ".antt/pkg/far");
    install(tmp, dir, "antt");
    installLibrary(dir, "extra");
    assert.match(antt(sharedHome, ["init"], { cwd: dir }).stderr, /left out far/);
    assert.deepEqual(mountsOf(dir), { ...LINKED, extra: "node_modules/@zeroae/antt-extra" });
    const checked = antt(sharedHome, ["check", "src"], { cwd: dir });
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  });

  test("a library installed in the project, or kept at .antt/lib, stays the project's own", (t) => {
    const mono = project("pinned");
    install(tmp, mono, "antt");
    installLibrary(mono, "extra", { t });
    const pinned = path.join(mono, "pinned");
    const pinnedHome = install(tmp, pinned, "antt");
    install(tmp, pinned, `antt-${PLATFORM}`);
    assert.match(antt(pinnedHome, ["init"], { cwd: pinned }).stderr, /left out extra/);
    assert.deepEqual(mountsOf(pinned), { std: "node_modules/@zeroae/antt/lib", native: "node_modules/@zeroae/antt/lib/native" });

    const kept = path.join(mono, "kept");
    fs.cpSync(path.join(globalHome, "lib"), path.join(kept, ".antt", "lib"), { recursive: true });
    installLibrary(kept, "plain", { mounts: {} });
    write(kept, "kept", { ...LINKED, extra: ".antt/pkg/extra" });
    assert.match(antt(globalHome, ["init"], { cwd: kept }).stderr, /left out extra/);
    assert.deepEqual(mountsOf(kept), { ...LINKED, plain: "node_modules/@zeroae/antt-plain" });
    // Links beside the kept library are ignored, and the library is not.
    write(kept, "kept", { ...LINKED, extra: ".antt/pkg/extra" });
    assert.match(antt(globalHome, ["check", "src"], { cwd: kept }).stderr, /names its library "std" too/);
    assert.ok(fs.existsSync(path.join(kept, ".antt", "pkg", ".gitignore")));
    assert.ok(!fs.existsSync(path.join(kept, ".antt", ".gitignore")));
  });

  test("a mount through another project's link follows the link's new place, not its old one", (t) => {
    const { mono, mid } = monorepo(t);
    const user = path.join(mono, "user");
    write(user, "user", { std: "../mid/.antt/lib", mid: "../mid" });
    fs.mkdirSync(path.join(mid, ".antt"));
    fs.symlinkSync(path.join(globalHome, "lib"), linkOf(mid));
    const checked = antt(globalHome, ["check", "src"], { cwd: user });
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
    assert.equal(fs.readlinkSync(linkOf(mid)), stdIn(mono));
  });

  test("init leaves a project file that is no JSON object as it is", () => {
    for (const text of ["null", "[]", '{"name":"a","mounts":"b"}', '{"name":"a","mounts":null}']) {
      const dir = project("no-object");
      fs.writeFileSync(path.join(dir, "antt-project.json"), text);
      const made = antt(globalHome, ["init"], { cwd: dir });
      assert.equal(made.status, 2);
      assert.match(made.stderr, /no JSON object/);
      assert.equal(fs.readFileSync(path.join(dir, "antt-project.json"), "utf8"), text);
    }
  });

  const passes = (home, args, cwd) => {
    const result = antt(home, args, { cwd });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  };

  // Projects `a` and `b` share `base`, and each has its own install.
  function twoInstalls() {
    const top = project("installs");
    const homes = ["a", "b"].map((name) => {
      const dir = path.join(top, name);
      install(tmp, dir, `antt-${PLATFORM}`);
      return install(tmp, dir, "antt");
    });
    write(path.join(top, "base"), "base", LINKED);
    for (const name of ["a", "b"]) {
      installLibrary(path.join(top, name), "extra");
      write(path.join(top, name), name, { ...LINKED, base: "../base", extra: "node_modules/@zeroae/antt-extra" });
    }
    return { top, homes };
  }

  test("the project that a command is about has the first say on the library of what it shares", () => {
    const { top } = twoInstalls();
    passes(globalHome, ["check", "../a/src", "-j", "1"], path.join(top, "b"));
    passes(globalHome, ["type", "../b/src/Lib.antt", "same"], path.join(top, "a"));
    fs.rmSync(path.join(top, "a", ".antt"), { recursive: true });
    passes(globalHome, ["info", "a/src/Lib.antt:3:5"], top);
  });

  test("init keeps to the library that the project's own mounts bring", () => {
    const { top, homes } = twoInstalls();
    const app = path.join(top, "a");
    write(path.join(top, "b"), "b", { std: "node_modules/@zeroae/antt/lib" });
    write(app, "a", { ...LINKED, b: "../b" });
    assert.match(antt(homes[0], ["init"], { cwd: app }).stderr, /left out extra/);
    assert.deepEqual(mountsOf(app), { ...LINKED, b: "../b" });
    passes(homes[0], ["check", "src"], app);
  });

  test("init keeps a library in a real folder under .antt/pkg, and a project that borrows this one's link", (t) => {
    const mono = project("own-folder");
    install(tmp, mono, "antt");
    installLibrary(mono, "extra", { t });
    const app = path.join(mono, "app");
    const vendored = path.join(app, ".antt", "pkg", "extra");
    write(vendored, "extra", LINKED);
    fs.cpSync(path.join(globalHome, "lib"), path.join(app, "std"), { recursive: true });
    fs.renameSync(installLibrary(mono, "base", { mounts: { std: "../app/.antt/lib" } }), path.join(mono, "base"));
    fs.symlinkSync(path.join(mono, "base"), path.join(mono, "node_modules", "@zeroae", "antt-base"));
    const mounts = { ...LINKED, extra: ".antt/pkg/extra", base: ".antt/pkg/base", reals: "std/reals" };
    write(app, "app", { ...mounts, std: path.join(globalHome, "lib") }); // as an old version wrote it
    antt(globalHome, ["init"], { cwd: app });
    assert.deepEqual(mountsOf(app), mounts);
    passes(globalHome, ["check", "src"], app);
    assert.equal(fs.readlinkSync(linkOf(vendored)), path.join(app, "std"));
  });

  const PINNED = { std: "node_modules/@zeroae/antt/lib", native: "node_modules/@zeroae/antt/lib/native" };
  const linkPackage = (prefix, name, target) => {
    const link = path.join(prefix, "node_modules", "@zeroae", name);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.rmSync(link, { force: true });
    fs.symlinkSync(path.relative(path.dirname(link), target), link);
    return link;
  };
  // Installs the package in a store under `prefix`, as the package managers do that keep one.
  function installInStore(prefix, folder) {
    const store = path.join(prefix, "node_modules", folder);
    install(tmp, store, `antt-${PLATFORM}`);
    return install(tmp, store, "antt");
  }

  for (const [manager, folder] of [
    ["pnpm", (version) => `.pnpm/@zeroae+antt@${version}`],
    ["npm --install-strategy=linked", (version) => `.store/@zeroae/antt@${version}-Xk3v`],
  ]) {
    test(`init writes a path that outlives an upgrade by ${manager}`, () => {
      const dir = project("store");
      const home = linkPackage(dir, "antt", installInStore(dir, folder("0.0.1")));
      const versioned = `node_modules/${folder("0.0.1")}/node_modules/@zeroae/antt/lib`;
      passes(home, ["init", "app"], dir);
      assert.deepEqual(mountsOf(dir), PINNED);
      write(dir, "app", { std: versioned, native: `${versioned}/native` }); // as an old version wrote it
      passes(home, ["init"], dir);
      assert.deepEqual(mountsOf(dir), PINNED);

      const [old, upgraded] = ["0.0.1", "0.0.2"].map((version) => path.join(dir, "node_modules", folder(version)));
      fs.renameSync(old, upgraded);
      linkPackage(dir, "antt", path.join(upgraded, "node_modules", "@zeroae", "antt"));
      passes(home, ["check", "src"], dir);
      assert.ok(!fs.existsSync(path.join(dir, ".antt")), "a local install needs no link");

      // The store of a workspace is outside its packages, so those have the link.
      const member = path.join(dir, "packages", "member");
      fs.mkdirSync(member, { recursive: true });
      linkPackage(member, "antt", fs.realpathSync(home));
      passes(home, ["init"], member);
      assert.deepEqual(mountsOf(member), LINKED);
    });
  }

  for (const [manager, store] of [
    ["pnpm global", ".pnpm"],
    ["pnpm", "node_modules/.pnpm"],
    ["npm linked", "node_modules/.store/@zeroae"],
  ]) {
    test(`init finds a library beside a global install by ${manager} across upgrades`, (t) => {
      const prefix = project("prefix");
      const app = project("app");
      const folder = (version) => path.join(prefix, store, `antt@${version}`);
      const old = folder("0.0.1");
      const upgraded = folder("0.0.2");
      install(tmp, old, `antt-${PLATFORM}`);
      const copy = install(tmp, old, "antt");
      const peer = path.join(prefix, store, "extra");
      linkPackage(peer, "antt", copy);
      linkPackage(prefix, "antt-extra", installLibrary(peer, "extra", { t }));
      // The prefix belongs to this launcher only when it links this copy.
      const other = project("other");
      linkPackage(prefix, "antt", globalHome);
      passes(copy, ["init", "other"], other);
      assert.deepEqual(mountsOf(other), LINKED);
      const home = linkPackage(prefix, "antt", copy);
      passes(home, ["init", "app"], app);
      assert.deepEqual(mountsOf(app), { ...LINKED, extra: ".antt/pkg/extra" });
      fs.writeFileSync(path.join(app, "src", "Lib.antt"), USES_EXTRA);
      passes(home, ["check", "src", "--no-cache"], app);

      fs.renameSync(old, upgraded);
      const next = path.join(upgraded, "node_modules", "@zeroae", "antt");
      linkPackage(prefix, "antt", next);
      linkPackage(peer, "antt", next);
      passes(home, ["check", "src", "--no-cache"], app);
      assert.equal(fs.realpathSync(linkOf(app)), path.join(next, "lib"));
    });
  }

  test("init uses the link when the package that runs is in a store and is not the project's own", () => {
    const dir = project("transitive");
    const home = installInStore(dir, ".pnpm/@zeroae+antt@0.0.1");
    passes(home, ["init", "app"], dir);
    assert.deepEqual(mountsOf(dir), LINKED);
    passes(home, ["check", "src"], dir);

    // The copy that runs from inside the project still comes before one that a package brings.
    install(tmp, dir, "antt");
    installLibrary(dir, "extra");
    const again = antt(home, ["init"], { cwd: dir });
    assert.match(again.stderr, /left out extra .*needs the library at/);
    assert.deepEqual(mountsOf(dir), LINKED);
    assert.equal(fs.readlinkSync(linkOf(dir)), path.join(home, "lib"));
    passes(home, ["check", "src"], dir);
  });

  test("init mounts a library that pnpm gives the same copy of std", (t) => {
    const dir = project("store-library");
    const copy = installInStore(dir, ".pnpm/@zeroae+antt@0.0.1");
    const home = linkPackage(dir, "antt", copy);
    const store = path.join(dir, "node_modules", ".pnpm", "@zeroae+antt-extra@0.1.0_@zeroae+antt@0.0.1");
    linkPackage(store, "antt", copy);
    linkPackage(dir, "antt-extra", installLibrary(store, "extra", { t }));
    const made = antt(home, ["init", "app"], { cwd: dir });
    assert.equal(made.stderr, "");
    assert.deepEqual(mountsOf(dir), { ...PINNED, extra: "node_modules/@zeroae/antt-extra" });
    fs.writeFileSync(path.join(dir, "src", "Lib.antt"), USES_EXTRA);
    passes(home, ["check", "src"], dir);
  });
});
