// `antt mcp`: an MCP server on standard input and output, one JSON message per line. It keeps
// one `antt lsp` process and presents what that answers as three read-only tools: diagnostics,
// hover and definition.
//
// A caller counts as `antt check` prints: lines and columns from 1, a column in characters.
// The language server counts from 0, a column in UTF-16 code units, so a place is converted on
// the way in and on the way out.
"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]; // of MCP, newest first

const COUNTING = "Lines and columns count from 1, a column in characters, as `antt check` prints them.";
const FILE = { type: "string", description: "The .antt file, absolute or relative to the server's working directory." };
const PLACE = {
  type: "object",
  properties: {
    file: FILE,
    line: { type: "integer", minimum: 1, description: "The line, from 1." },
    column: { type: "integer", minimum: 1, description: "The column, from 1, in characters. Give this or `name`." },
    name: {
      type: "string",
      description: "A name or a hole written on the line, such as `sum` or `?rest`: every place it stands there is answered for. Give this or `column`.",
    },
  },
  required: ["file", "line"],
  additionalProperties: false,
};
const TOOLS = [
  {
    name: "diagnostics",
    title: "Diagnostics of an AnTT file",
    description:
      "Checks an AnTT file as it is on disk now and lists its diagnostics: each error, warning and note, and each hole with its goal, " +
      `as \`file:line:column: severity: code: message\`. ${COUNTING}`,
    inputSchema: { type: "object", properties: { file: FILE }, required: ["file"], additionalProperties: false },
  },
  {
    name: "hover",
    title: "What stands at a place of an AnTT file",
    description:
      "Shows what AnTT's language server shows at a place of a file as it is on disk now: at a name its type, " +
      `as declared and at this use; at a hole its goal and the context. ${COUNTING}`,
    inputSchema: PLACE,
  },
  {
    name: "definition",
    title: "Where a name of an AnTT file is defined",
    description:
      "Finds where the name at a place of a file is defined: its file, line and column, in the same file, in another module " +
      `or in the bundled library. ${COUNTING}`,
    inputSchema: PLACE,
  },
].map((tool) => ({ ...tool, annotations: { readOnlyHint: true } }));

const SEVERITIES = { 1: "error", 2: "warning", 3: "information", 4: "hint" };

// What ends a name in AnTT's text (its docs/surface-syntax.md, §2.1). A dot joins the parts of a
// qualified name, such as `std.List.List`.
const ENDS_A_NAME = /[\s(){}⦃⦄.;,@"«»]/;

// Where `name` stands on a line as a whole name, or as whole parts of a qualified one, as offsets
// in UTF-16 code units.
function occurrences(line, name) {
  const found = [];
  for (let at = line.indexOf(name); at >= 0; at = line.indexOf(name, at + 1)) {
    const before = line[at - 1];
    const after = line[at + name.length];
    if ((before === undefined || ENDS_A_NAME.test(before)) && (after === undefined || ENDS_A_NAME.test(after))) {
      found.push(at);
    }
  }
  return found;
}

// antt ends a line at a line feed alone.
const linesOf = (text) => text.split("\n");
// Between a column in characters, from 1, and an offset in UTF-16 code units, from 0.
const unitsBefore = (line, column) => Array.from(line).slice(0, column - 1).join("").length;
const columnAt = (line, units) => Array.from(line.slice(0, units)).length + 1;

function fileOf(uri) {
  try {
    return fileURLToPath(uri);
  } catch {
    return uri;
  }
}

// One `antt lsp` process. `request` answers with the result of a request, and fails if the server
// refuses it or ends first; `ended` is called once when the process is gone.
function languageServer(executable, ended) {
  const child = spawn(executable, ["lsp", "--stdio"], { stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map();
  const texts = new Map(); // the text that the server holds of each open document, by URI
  let documentVersion = 0;
  let ids = 0;
  let buffer = Buffer.alloc(0);
  let gone;
  const send = (message) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  };
  const server = {
    child,
    diagnostics: new Map(), // the diagnostics it last published for each file, by path
    notify: (method, params) => send({ method, params }),
    // Makes `text` the text that the server holds of the document, which is the file's on disk now.
    hold(uri, text) {
      const held = texts.get(uri);
      documentVersion += 1;
      if (held === undefined) {
        server.notify("textDocument/didOpen", { textDocument: { uri, languageId: "antt", version: documentVersion, text } });
      } else if (held !== text) {
        server.notify("textDocument/didChange", { textDocument: { uri, version: documentVersion }, contentChanges: [{ text }] });
      } else {
        // Its text is the same, but a file it imports may not be: a save makes the server look.
        server.notify("textDocument/didSave", { textDocument: { uri } });
      }
      texts.set(uri, text);
    },
    request(method, params) {
      if (gone) return Promise.reject(gone);
      ids += 1;
      const id = ids;
      send({ id, method, params });
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
  };
  const end = (reason) => {
    if (gone) return;
    gone = new Error(`the language server (antt lsp) ${reason}`);
    for (const { reject } of pending.values()) reject(gone);
    pending.clear();
    ended();
  };
  child.on("error", (error) => end(`could not start: ${error.message}`));
  child.on("exit", (code, signal) => end(`ended ${signal ? `by ${signal}` : `with exit status ${code}`}`));
  child.stdin.on("error", () => {}); // a write to a server that is gone: its exit says so
  child.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const head = buffer.indexOf("\r\n\r\n");
      if (head < 0) return;
      const length = Number(/content-length: *(\d+)/i.exec(buffer.subarray(0, head).toString())?.[1]);
      if (buffer.length < head + 4 + length) return;
      const message = JSON.parse(buffer.subarray(head + 4, head + 4 + length).toString());
      buffer = buffer.subarray(head + 4 + length);
      if (message.method === "textDocument/publishDiagnostics") {
        server.diagnostics.set(fileOf(message.params.uri), message.params.diagnostics);
      } else if (message.method && message.id !== undefined) {
        send({ id: message.id, error: { code: -32601, message: `no such method: ${message.method}` } });
      } else if (pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
        else resolve(message.result);
      }
    }
  });
  server.ready = server
    .request("initialize", { processId: process.pid, rootUri: pathToFileURL(process.cwd()).href, capabilities: {} })
    .then(() => server.notify("initialized", {}));
  return server;
}

// Serves until standard input closes or a signal comes. `executable` is antt's; `link(file)` makes
// the library link of the project that `file` is in.
function serve({ executable, link, version }) {
  let lsp;
  const running = () => {
    if (!lsp) {
      const started = languageServer(executable, () => {
        if (lsp === started) lsp = undefined; // the next call starts another
      });
      lsp = started;
    }
    return lsp;
  };

  const shown = (file) => {
    const relative = path.relative(process.cwd(), file);
    return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : file;
  };

  // Gives the language server the file as it is on disk now, and answers with the document.
  async function documentOf(args) {
    if (typeof args.file !== "string" || args.file === "") throw new Error("`file` has to be the path of a file");
    const file = path.resolve(args.file);
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      throw new Error(`could not read ${args.file}: ${error.message}`);
    }
    link(file);
    const server = running();
    await server.ready;
    const uri = pathToFileURL(file).href;
    server.hold(uri, text);
    return { server, uri, file, lines: linesOf(text) };
  }

  // The places that a call names, as offsets in UTF-16 code units on one line.
  function places(document, args) {
    const { line, column, name } = args;
    const label = shown(document.file);
    if (!Number.isInteger(line) || line < 1) throw new Error("`line` has to be a whole number, from 1");
    if ((column === undefined) === (name === undefined)) throw new Error("give either `column` or `name`, and not both");
    if (line > document.lines.length) throw new Error(`${label} has ${document.lines.length} lines, so no line ${line}`);
    const text = document.lines[line - 1];
    if (name === undefined) {
      const characters = Array.from(text).length;
      if (!Number.isInteger(column) || column < 1) throw new Error("`column` has to be a whole number, from 1");
      if (column > characters + 1) throw new Error(`line ${line} of ${label} has ${characters} characters, so no column ${column}`);
      return [{ line: line - 1, character: unitsBefore(text, column) }];
    }
    if (typeof name !== "string" || name === "") throw new Error("`name` has to be a name written on the line");
    const found = occurrences(text, name);
    if (found.length === 0) throw new Error(`no \`${name}\` on line ${line} of ${label}, which reads: ${text}`);
    return found.map((character) => ({ line: line - 1, character }));
  }

  // A position of the language server, as a caller counts. `lines` are the lines of its file.
  // A line that cannot be read is taken to hold no character wider than one unit.
  const counted = (lines, position) => {
    const line = lines[position.line];
    return `${position.line + 1}:${line === undefined ? position.character + 1 : columnAt(line, position.character)}`;
  };
  const linesAt = (document, file) => {
    if (file === document.file) return document.lines;
    try {
      return linesOf(fs.readFileSync(file, "utf8"));
    } catch {
      return [];
    }
  };

  const tools = {
    async diagnostics(args) {
      const document = await documentOf(args);
      const { server, file, lines } = document;
      // The server answers in turn, so when this answer is here, so is what the file's change published.
      await server.request("antt-mcp/sync", {}).catch((error) => {
        if (error.code === undefined) throw error;
      });
      const found = server.diagnostics.get(file);
      if (!found) throw new Error(`the language server reported nothing for ${shown(file)}`);
      if (found.length === 0) return [`${shown(file)}: no diagnostics`];
      return found.map((diagnostic) => {
        const kind = [SEVERITIES[diagnostic.severity], diagnostic.code].filter(Boolean).join(": ");
        return `${shown(file)}:${counted(lines, diagnostic.range.start)}: ${kind}: ${diagnostic.message}`;
      });
    },

    async hover(args) {
      const document = await documentOf(args);
      const { server, uri, file, lines } = document;
      const answers = [];
      for (const position of places(document, args)) {
        const hover = await server.request("textDocument/hover", { textDocument: { uri }, position });
        if (!hover) {
          answers.push(`${shown(file)}:${counted(lines, position)}: the language server shows nothing here`);
          continue;
        }
        const range = hover.range ? `${counted(lines, hover.range.start)}-${counted(lines, hover.range.end)}` : counted(lines, position);
        const parts = [].concat(hover.contents).map((part) => (typeof part === "string" ? part : part.value));
        answers.push(`${shown(file)}:${range}\n${parts.join("\n\n")}`);
      }
      return answers;
    },

    async definition(args) {
      const document = await documentOf(args);
      const { server, uri, file, lines } = document;
      const answers = [];
      for (const position of places(document, args)) {
        const found = await server.request("textDocument/definition", { textDocument: { uri }, position });
        const sites = [].concat(found ?? []).map((site) => {
          const target = fileOf(site.uri ?? site.targetUri);
          const start = (site.range ?? site.targetSelectionRange).start;
          return `${shown(target)}:${counted(linesAt(document, target), start)}`;
        });
        const from = `${shown(file)}:${counted(lines, position)}`;
        answers.push(sites.length ? `${from}: defined at ${sites.join(" and at ")}` : `${from}: the language server finds no definition here`);
      }
      return answers;
    },
  };

  const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const refuse = (id, code, message) => write({ id, error: { code, message } });
  let calls = Promise.resolve(); // one call at a time: the language server holds one analysis

  function call(id, params) {
    const tool = Object.hasOwn(tools, params?.name) ? tools[params.name] : undefined;
    if (!tool) return refuse(id, -32602, `no such tool: ${params?.name}`);
    calls = calls.then(async () => {
      try {
        const answers = await tool(params.arguments ?? {});
        write({ id, result: { content: answers.map((text) => ({ type: "text", text })) } });
      } catch (error) {
        write({ id, result: { content: [{ type: "text", text: error.message }], isError: true } });
      }
    });
  }

  function receive(line) {
    if (line.trim() === "") return;
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      return refuse(null, -32700, `not JSON: ${error.message}`);
    }
    if (message === null || typeof message !== "object" || Array.isArray(message)) return refuse(null, -32600, "not a request");
    const { id, method, params } = message;
    if (id === undefined || id === null || "result" in message || "error" in message) return; // a notification, or an answer
    if (typeof method !== "string") return refuse(id, -32600, "not a request: `method` has to be a text");
    if (method === "initialize") {
      const asked = params?.protocolVersion;
      return write({
        id,
        result: {
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "antt", title: "AnTT language server", version },
        },
      });
    }
    if (method === "ping") return write({ id, result: {} });
    if (method === "tools/list") return write({ id, result: { tools: TOOLS } });
    if (method === "tools/call") return call(id, params);
    refuse(id, -32601, `no such method: ${method}`);
  }

  // Stops the language server, then does `after`.
  let stopping = false;
  function stop(after) {
    if (stopping) return;
    stopping = true;
    const child = lsp?.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return after();
    const lastResort = setTimeout(() => child.kill("SIGKILL"), 2000);
    child.once("exit", () => {
      clearTimeout(lastResort);
      after();
    });
    child.kill("SIGTERM");
  }

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () =>
      stop(() => {
        process.removeAllListeners(signal);
        process.kill(process.pid, signal);
      }),
    );
  }
  process.stdout.on("error", () => stop(() => process.exit(1))); // the client is gone

  let rest = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop();
    for (const line of lines) receive(line);
  });
  process.stdin.on("end", () => {
    receive(rest); // a last line that no line feed ended; a call in it is stopped with the rest
    stop(() => process.exit(0));
  });
}

module.exports = { serve };
