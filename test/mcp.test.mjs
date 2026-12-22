// Tests `antt mcp` as an MCP client would use it: the packed packages installed as npm would
// install them, the launcher started in a workspace, and one JSON message per line each way.
// Needs `npm run assemble` with a --binary for this machine's platform first.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { PLATFORM, install, installLibrary, skip } from "./installed.mjs";

let tmp;
let home; // @zeroae/antt installed outside any project
let cache;

const LINKED = { std: ".antt/lib", native: ".antt/lib/native" };

const FOO = `from Prim.Native.Nat use suc, zero, ℕ, ◌+◌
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

// 𝔹 is outside the Basic Multilingual Plane: one character, two UTF-16 code units.
const WIDE = `from Prim.Native.Nat use ℕ, ◌+◌

𝔹𝔹 : ℕ
𝔹𝔹 = 1

twice : ℕ
twice = 𝔹𝔹 + 𝔹𝔹 + ?h
`;

const BASE = `from Prim.Native.Nat use ℕ

pub one : ℕ
one = 1
`;

const BAD = `from Prim.Native.Nat use ℕ

bad : ℕ
bad = ℕ
`;

// A workspace with one project below it, as a fresh clone: the library is mounted through a link
// that is not there yet.
function workspace() {
  const top = fs.mkdtempSync(path.join(tmp, "workspace-"));
  const dir = path.join(top, "proofs");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "antt-project.json"), JSON.stringify({ name: "proofs", mounts: LINKED, "native-extensions": ["nat"] }));
  fs.writeFileSync(path.join(dir, "src", "Lib.antt"), "pub mod Foo\npub mod Wide\npub mod Bad\npub mod Base\n");
  fs.writeFileSync(path.join(dir, "src", "Base.antt"), BASE);
  fs.writeFileSync(path.join(dir, "src", "Foo.antt"), FOO);
  fs.writeFileSync(path.join(dir, "src", "Wide.antt"), WIDE);
  fs.writeFileSync(path.join(dir, "src", "Bad.antt"), BAD);
  return top;
}

// Starts `antt mcp` in `cwd` and speaks to it. Every line of its standard output is kept in `lines`.
function client(t, cwd, { initialize = true } = {}) {
  const server = spawn(process.execPath, [path.join(home, "bin", "antt.js"), "mcp"], {
    cwd,
    env: { ...process.env, ANTT_CACHE_DIR: cache },
    stdio: ["pipe", "pipe", "ignore"],
  });
  t.after(() => server.kill("SIGKILL")); // or a failed assertion would leave it running, and the run with it
  const lines = [];
  const waiting = new Map();
  let rest = "";
  server.stdout.setEncoding("utf8");
  server.stdout.on("data", (chunk) => {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop();
    for (const line of parts) {
      lines.push(line);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue; // the test of standard output finds it in `lines`
      }
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  let id = 0;
  const request = (method, params) => {
    id += 1;
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return new Promise((resolve) => waiting.set(id, resolve));
  };
  const self = {
    server,
    lines,
    request,
    exited: new Promise((resolve) => server.on("exit", (code, signal) => resolve({ code, signal }))),
    // The text of a tool's answer; `failed` says whether the tool called it an error.
    async call(name, args) {
      const { result, error } = await request("tools/call", { name, arguments: args });
      assert.equal(error, undefined, JSON.stringify(error));
      return { failed: result.isError === true, text: result.content.map((part) => part.text).join("\n") };
    },
    async answer(name, args) {
      const { failed, text } = await self.call(name, args);
      assert.equal(failed, false, text);
      return text;
    },
  };
  if (initialize) {
    self.started = request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    }).then((answer) => {
      server.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      return answer;
    });
  }
  return self;
}

describe("antt mcp", { skip, timeout: 120_000 }, () => {
  before(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "antt-mcp-test-"))); // macOS keeps its temporary folder behind a link
    cache = path.join(tmp, "cache");
    const prefix = path.join(tmp, "global");
    home = install(tmp, prefix, "antt");
    install(tmp, prefix, `antt-${PLATFORM}`);
  });
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test("it answers initialize, ping and tools/list, with three read-only tools", async (t) => {
    const mcp = client(t, workspace());
    const started = await mcp.started;
    assert.equal(started.result.protocolVersion, "2025-06-18");
    assert.equal(started.result.serverInfo.name, "antt");
    assert.deepEqual(started.result.capabilities, { tools: {} });
    assert.deepEqual((await mcp.request("ping")).result, {});
    const { tools } = (await mcp.request("tools/list")).result;
    assert.deepEqual(tools.map((tool) => tool.name), ["diagnostics", "hover", "definition"]);
    for (const tool of tools) {
      assert.equal(tool.inputSchema.type, "object", tool.name);
      assert.ok(tool.inputSchema.required.includes("file"), tool.name);
      assert.ok(tool.description, tool.name);
      assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    }
    const unknown = await mcp.request("resources/list");
    assert.equal(unknown.error.code, -32601);
  });

  test("diagnostics reports a hole with its goal, and an error, each at its place", async (t) => {
    const top = workspace();
    const mcp = client(t, top);
    const holes = await mcp.answer("diagnostics", { file: "proofs/src/Foo.antt" });
    assert.match(holes, /^proofs\/src\/Foo\.antt:13:19: information: Goal: ⊢ b \+ b ≡ b \+ b$/m);
    assert.doesNotMatch(holes, /: error: /);
    const errors = await mcp.answer("diagnostics", { file: path.join(top, "proofs", "src", "Bad.antt") });
    assert.match(errors, /^proofs\/src\/Bad\.antt:4:7: error: TypeMismatch: expected type `ℕ`, but this has type `Type 0`$/m);
    assert.equal(fs.readlinkSync(path.join(top, "proofs", ".antt", "lib")), path.join(home, "lib"), "the fresh clone has its link");
  });

  test("hover shows a hole's goal with its context, and a name's type", async (t) => {
    const mcp = client(t, workspace());
    const hole = await mcp.answer("hover", { file: "proofs/src/Foo.antt", line: 13, column: 19 });
    assert.equal(hole, "proofs/src/Foo.antt:13:19-13:24\n```antt\n⊢ b + b ≡ b + b\n```\n\ncontext:\n```antt\na : ℕ\nb : ℕ\np : a ≡ b\n```");
    const name = await mcp.answer("hover", { file: "proofs/src/Foo.antt", line: 8, column: 8 });
    assert.match(name, /^proofs\/src\/Foo\.antt:8:7-8:10\n```antt\nsum : List ℕ → ℕ\n```/);
    const blank = await mcp.answer("hover", { file: "proofs/src/Foo.antt", line: 4, column: 1 });
    assert.equal(blank, "proofs/src/Foo.antt:4:1: the language server shows nothing here");
  });

  test("definition leads to a name of the same file, and to one of the bundled library", async (t) => {
    const top = workspace();
    const mcp = client(t, top);
    const own = await mcp.answer("definition", { file: "proofs/src/Foo.antt", line: 8, column: 7 });
    assert.equal(own, "proofs/src/Foo.antt:8:7: defined at proofs/src/Foo.antt:5:1");
    const bundled = await mcp.answer("definition", { file: "proofs/src/Foo.antt", line: 10, column: 7 });
    const site = /^proofs\/src\/Foo\.antt:10:7: defined at (proofs\/\.antt\/lib\/src\/Path\.antt):(\d+):(\d+)$/.exec(bundled);
    assert.ok(site, bundled);
    const line = fs.readFileSync(path.join(top, site[1]), "utf8").split("\n")[site[2] - 1];
    assert.equal(Array.from(line).slice(site[3] - 1, site[3] - 1 + 4).join(""), "refl", line);
    // A place that a tool returns works as given.
    const there = await mcp.answer("hover", { file: site[1], line: Number(site[2]), column: Number(site[3]) });
    assert.match(there, /refl/);
  });

  test("a place is a column or a name, with the same answer, and a name that stands twice is answered twice", async (t) => {
    const mcp = client(t, workspace());
    const file = "proofs/src/Foo.antt";
    assert.equal(await mcp.answer("hover", { file, line: 13, name: "?rest" }), await mcp.answer("hover", { file, line: 13, column: 19 }));
    assert.equal(await mcp.answer("hover", { file, line: 8, name: "sum" }), await mcp.answer("hover", { file, line: 8, column: 7 }));
    assert.equal(await mcp.answer("definition", { file, line: 8, name: "sum" }), await mcp.answer("definition", { file, line: 8, column: 7 }));
    const twice = await mcp.request("tools/call", { name: "definition", arguments: { file, line: 12, name: "a" } });
    assert.deepEqual(twice.result.content.map((part) => part.text), [
      "proofs/src/Foo.antt:12:9: defined at proofs/src/Foo.antt:12:9",
      "proofs/src/Foo.antt:12:20: defined at proofs/src/Foo.antt:12:9",
      "proofs/src/Foo.antt:12:28: defined at proofs/src/Foo.antt:12:9",
      "proofs/src/Foo.antt:12:32: defined at proofs/src/Foo.antt:12:9",
    ]);
    const absent = await mcp.call("hover", { file, line: 8, name: "su" });
    assert.ok(absent.failed);
    assert.match(absent.text, /no `su` on line 8 of proofs\/src\/Foo\.antt/);
    for (const args of [{ file, line: 8 }, { file, line: 8, column: 7, name: "sum" }, { file, line: 99, column: 1 }, { file, line: 8, column: 99 }]) {
      assert.ok((await mcp.call("hover", args)).failed, JSON.stringify(args));
    }
  });

  test("a column counts characters as antt check does, past a character outside the Basic Multilingual Plane", async (t) => {
    const top = workspace();
    const check = spawnSync(process.execPath, [path.join(home, "bin", "antt.js"), "check", "--allow-holes", "proofs/src/Wide.antt"], {
      cwd: top,
      encoding: "utf8",
      env: { ...process.env, ANTT_CACHE_DIR: cache, TERM: "dumb" },
    });
    const printed = /Wide\.antt:7:(\d+)/.exec(check.stdout + check.stderr);
    assert.equal(printed?.[1], "19", check.stdout + check.stderr);
    const mcp = client(t, top);
    const file = "proofs/src/Wide.antt";
    assert.match(await mcp.answer("diagnostics", { file }), /^proofs\/src\/Wide\.antt:7:19: information: Goal: ⊢ ℕ$/m);
    assert.equal(await mcp.answer("hover", { file, line: 7, column: 19 }), "proofs/src/Wide.antt:7:19-7:21\n```antt\n⊢ ℕ\n```");
    const named = await mcp.request("tools/call", { name: "hover", arguments: { file, line: 7, name: "𝔹𝔹" } });
    assert.deepEqual(named.result.content.map((part) => part.text.split("\n")[0]), ["proofs/src/Wide.antt:7:9-7:11", "proofs/src/Wide.antt:7:14-7:16"]);
    assert.equal(await mcp.answer("definition", { file, line: 7, column: 14 }), "proofs/src/Wide.antt:7:14: defined at proofs/src/Wide.antt:3:1");
  });

  test("each call answers for the files as they are on disk", async (t) => {
    const top = workspace();
    const mcp = client(t, top);
    const file = path.join(top, "proofs", "src", "Bad.antt");
    assert.match(await mcp.answer("diagnostics", { file }), /TypeMismatch/);
    fs.writeFileSync(file, BAD.replace("bad = ℕ", "bad = ?later"));
    const mended = await mcp.answer("diagnostics", { file });
    assert.doesNotMatch(mended, /TypeMismatch/);
    assert.match(mended, /^proofs\/src\/Bad\.antt:4:7: information: Goal: ⊢ ℕ$/m);

    // A file made after the start, which imports one that then changes.
    const user = path.join(top, "proofs", "src", "User.antt");
    fs.appendFileSync(path.join(top, "proofs", "src", "Lib.antt"), "pub mod User\n");
    fs.writeFileSync(user, "from Prim.Native.Nat use ℕ\nfrom proofs.Base use one\n\nit : ℕ\nit = one\n");
    assert.doesNotMatch(await mcp.answer("diagnostics", { file: user }), /: error: /);
    fs.writeFileSync(path.join(top, "proofs", "src", "Base.antt"), BASE.replaceAll("one", "renamed"));
    assert.match(await mcp.answer("diagnostics", { file: user }), /^proofs\/src\/User\.antt:2:\d+: error: /m);
  });

  test("a call names a file of a project outside the working directory, whose link is made then", async (t) => {
    const elsewhere = workspace();
    const mcp = client(t, workspace());
    const file = path.join(elsewhere, "proofs", "src", "Foo.antt");
    const text = await mcp.answer("diagnostics", { file });
    assert.ok(text.includes(`${file}:13:19: information: Goal: ⊢ b + b ≡ b + b`), text);
    assert.doesNotMatch(text, /: error: /);
  });

  test("a call that cannot be answered is a tool error, and the server goes on", async (t) => {
    const mcp = client(t, workspace());
    const missing = await mcp.call("diagnostics", { file: "proofs/src/Gone.antt" });
    assert.ok(missing.failed);
    assert.match(missing.text, /could not read proofs\/src\/Gone\.antt: ENOENT/);
    assert.ok((await mcp.call("hover", { line: 1, column: 1 })).failed);
    const unknown = await mcp.request("tools/call", { name: "check", arguments: {} });
    assert.equal(unknown.error.code, -32602);
    mcp.server.stdin.write("not json\n");
    assert.match(await mcp.answer("diagnostics", { file: "proofs/src/Foo.antt" }), /Goal/);
    assert.equal(JSON.parse(mcp.lines.find((line) => line.includes("-32700"))).id, null);
  });

  test("a name may be qualified, and lines are counted as antt counts them", async (t) => {
    const top = workspace();
    const mcp = client(t, top);
    const file = "proofs/src/Qualified.antt";
    fs.appendFileSync(path.join(top, "proofs", "src", "Lib.antt"), "pub mod Qualified\n");
    // antt ends a line at a line feed alone, so the carriage return leaves the hole on line 5.
    fs.writeFileSync(path.join(top, file), "from Prim.Native.Nat use ℕ\n\n-- a\rb\nn : Prim.Native.Nat.ℕ\nn = ?x\n");
    assert.match(await mcp.answer("diagnostics", { file }), /^proofs\/src\/Qualified\.antt:5:5: information: Goal: ⊢ ℕ$/m);
    assert.match(await mcp.answer("hover", { file, line: 5, name: "?x" }), /^proofs\/src\/Qualified\.antt:5:5-5:7\n/);
    const qualified = await mcp.answer("hover", { file, line: 4, name: "Prim.Native.Nat.ℕ" });
    assert.equal(qualified, await mcp.answer("hover", { file, line: 4, column: 21 }));
    assert.match(qualified, /^proofs\/src\/Qualified\.antt:4:5-4:22\n```antt\n\(Prim\.Native\.Nat\) ℕ : Type 0\n/);
    assert.ok((await mcp.call("hover", { file, line: 4, name: "Native.Na" })).failed, "part of a name is no name");
  });

  test("a request that is no request is refused, and a last line with no line feed is answered", async (t) => {
    const mcp = client(t, workspace());
    await mcp.started;
    mcp.server.stdin.write('{"jsonrpc":"2.0","id":41,"method":5}\n');
    mcp.server.stdin.end('{"jsonrpc":"2.0","id":42,"method":"ping"}');
    assert.deepEqual(await mcp.exited, { code: 0, signal: null });
    const answers = mcp.lines.map((line) => JSON.parse(line));
    assert.equal(answers.find((answer) => answer.id === 41).error.code, -32600);
    assert.deepEqual(answers.find((answer) => answer.id === 42).result, {});
  });

  // The `antt lsp` processes that the server started and that still run.
  const children = (mcp) => spawnSync("pgrep", ["-P", String(mcp.server.pid)], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean).map(Number);
  const runs = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  test("when the language server dies, the next call starts another", async (t) => {
    const mcp = client(t, workspace());
    assert.match(await mcp.answer("diagnostics", { file: "proofs/src/Foo.antt" }), /Goal/);
    const [first] = children(mcp);
    process.kill(first, "SIGKILL");
    while (runs(first) && children(mcp).includes(first)) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.match(await mcp.answer("hover", { file: "proofs/src/Foo.antt", line: 13, name: "?rest" }), /⊢ b \+ b ≡ b \+ b/);
    const [second] = children(mcp);
    assert.notEqual(second, first);
    t.after(() => runs(second) && process.kill(second, "SIGKILL"));
  });

  test("standard output carries protocol messages only", async (t) => {
    const mcp = client(t, workspace());
    await mcp.started;
    await mcp.answer("diagnostics", { file: "proofs/src/Foo.antt" });
    await mcp.call("diagnostics", { file: "proofs/src/Gone.antt" });
    await mcp.answer("hover", { file: "proofs/src/Bad.antt", line: 4, column: 7 });
    await mcp.request("ping");
    assert.equal(mcp.lines.length, 5);
    for (const line of mcp.lines) {
      const message = JSON.parse(line);
      assert.equal(message.jsonrpc, "2.0", line);
      assert.ok("result" in message, line);
    }
  });

  for (const [how, end, expected] of [
    ["closing standard input", (mcp) => mcp.server.stdin.end(), { code: 0, signal: null }],
    ["SIGTERM", (mcp) => mcp.server.kill("SIGTERM"), { code: null, signal: "SIGTERM" }],
  ]) {
    test(`${how} ends the server and its language server`, async (t) => {
      const mcp = client(t, workspace());
      await mcp.answer("diagnostics", { file: "proofs/src/Foo.antt" });
      const [lsp] = children(mcp);
      assert.ok(runs(lsp));
      end(mcp);
      assert.deepEqual(await mcp.exited, expected);
      assert.ok(!runs(lsp), "antt lsp is gone");
    });
  }

  test("the package depends on the platforms' packages alone, and the launcher's help names the command", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(home, "package.json"), "utf8"));
    assert.equal(manifest.dependencies, undefined);
    assert.ok(Object.keys(manifest.optionalDependencies).every((name) => name.startsWith("@zeroae/antt-")));
    for (const file of fs.readdirSync(path.join(home, "bin"))) {
      const required = Array.from(fs.readFileSync(path.join(home, "bin", file), "utf8").matchAll(/require(?:\.resolve)?\((["'`])(.*?)\1\)/g), (m) => m[2]);
      for (const name of required) assert.match(name, /^(node:|\.\.?\/|@zeroae\/antt-)/, `${file} requires ${name}`);
    }
    const run = (args) => spawnSync(process.execPath, [path.join(home, "bin", "antt.js"), ...args], { encoding: "utf8", env: { ...process.env, TERM: "dumb" } });
    assert.match(run(["help"]).stdout, /antt mcp \(/);
    const extra = run(["mcp", "--port", "1"]);
    assert.equal(extra.status, 2);
    assert.match(extra.stderr, /usage: antt mcp/);
    const bare = fs.mkdtempSync(path.join(tmp, "bare-"));
    const alone = install(tmp, bare, "antt");
    const none = spawnSync(process.execPath, [path.join(alone, "bin", "antt.js"), "mcp"], { encoding: "utf8", input: "" });
    assert.equal(none.status, 2);
    assert.match(none.stderr, new RegExp(`no antt executable for ${PLATFORM}`));
    assert.equal(none.stdout, "");
  });

  test("mcp dynamically links .antt/pkg/ libraries and answers diagnostics, hover and definition into read-only node_modules", async (t) => {
    const top = fs.mkdtempSync(path.join(tmp, "mcp-pkg-"));
    install(tmp, top, "antt");
    install(tmp, top, `antt-${PLATFORM}`);
    const extraDir = installLibrary(top, "extra", { t });

    // Start external (npx-like) `home` MCP server BEFORE the project exists, then create the project
    // mounting `.antt/pkg/extra` and query diagnostics, hover and definition on it.
    const mcp = client(t, top);
    await mcp.started;

    const proj = path.join(top, "proofs");
    fs.mkdirSync(path.join(proj, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(proj, "antt-project.json"),
      JSON.stringify({ name: "proofs", mounts: { ...LINKED, extra: ".antt/pkg/extra" }, "native-extensions": ["nat"] }),
    );
    fs.writeFileSync(
      path.join(proj, "src", "Lib.antt"),
      "from extra use extra_id\nfrom std.Path use ◌≡◌\n\npub ok : (A : Type 0) → A ≡ A\nok = extra_id\n",
    );

    const diag = await mcp.answer("diagnostics", { file: "proofs/src/Lib.antt" });
    assert.doesNotMatch(diag, /: (?:error|warning): /);
    assert.equal(fs.readlinkSync(path.join(proj, ".antt", "pkg", "extra")), extraDir);
    assert.equal(fs.readlinkSync(path.join(proj, ".antt", "lib")), path.join(top, "node_modules", "@zeroae", "antt", "lib"));

    const hov = await mcp.answer("hover", { file: "proofs/src/Lib.antt", line: 5, name: "extra_id" });
    assert.match(hov, /\(A : Type 0\) → A ≡ A/);

    const def = await mcp.answer("definition", { file: "proofs/src/Lib.antt", line: 5, name: "extra_id" });
    const site = /^proofs\/src\/Lib\.antt:5:6: defined at ([^:]+):(\d+):(\d+)$/.exec(def);
    assert.ok(site, def);
    assert.equal(fs.realpathSync(path.join(top, site[1])), fs.realpathSync(path.join(extraDir, "src", "Lib.antt")));

    // Hovering at the definition site inside read-only node_modules also works with zero writes.
    const depHov = await mcp.answer("hover", { file: site[1], line: Number(site[2]), column: Number(site[3]) });
    assert.match(depHov, /\(A : Type 0\) → A ≡ A/);
  });

  test("projects that share one but need different libraries are each answered with their own", async (t) => {
    const top = fs.mkdtempSync(path.join(tmp, "mcp-shared-"));
    const write = (name, mounts, text) => {
      fs.mkdirSync(path.join(top, name, "src"), { recursive: true });
      fs.writeFileSync(path.join(top, name, "antt-project.json"), JSON.stringify({ name: path.basename(name), mounts, "native-extensions": ["nat"] }));
      fs.writeFileSync(path.join(top, name, "src", "Lib.antt"), text);
    };
    // The server finds what lies deeper later: `one` and `two`, what each mounts, then `z`, which ties them together.
    write("libs/deep/z", { ...LINKED, base_one: "../../base_one", base_two: "../../base_two" }, "");
    for (const app of ["one", "two"]) write(`libs/base_${app}`, LINKED, "from std.Path use refl, ◌≡◌\n\npub same : (A : Type 0) → A ≡ A\nsame A = refl\n");
    for (const app of ["one", "two"]) {
      install(tmp, path.join(top, app), "antt");
      installLibrary(path.join(top, app), "extra");
      write(
        app,
        { ...LINKED, [`base_${app}`]: `../libs/base_${app}`, extra: "node_modules/@zeroae/antt-extra" },
        `from base_${app} use same\nfrom extra use extra_id\nfrom std.Path use ◌≡◌\n\npub ok : (A : Type 0) → A ≡ A\nok = extra_id\n\npub ok2 : (A : Type 0) → A ≡ A\nok2 = same\n`,
      );
    }
    const mcp = client(t, top);
    await mcp.started;
    for (const app of ["one", "two", "one"]) {
      assert.doesNotMatch(await mcp.answer("diagnostics", { file: `${app}/src/Lib.antt` }), /: (?:error|warning): /, app);
    }
  });
});
