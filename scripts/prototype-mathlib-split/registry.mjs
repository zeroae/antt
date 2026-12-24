#!/usr/bin/env node
// PROTOTYPE, throwaway. See README.md in this folder.
//
// A read-only npm registry for the tarballs that pack.mjs wrote, on this machine alone. It is
// enough for `npm install`, which is how the demo shows that npm resolves the packages'
// dependencies. Nothing is published anywhere.
//
//   node registry.mjs [--dir work/mathlib-split/registry] [--port 48731]
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function serve(dir, port = 0) {
  const index = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
  const asked = [];
  const server = http.createServer((request, response) => {
    const url = decodeURIComponent(request.url.split("?")[0]).replace(/^\//, "");
    const origin = `http://${request.headers.host}`;
    if (request.method !== "GET") {
      response.writeHead(404).end("{}");
    } else if (url.startsWith("-/tarballs/")) {
      const file = path.join(dir, path.basename(url));
      if (!fs.existsSync(file)) return response.writeHead(404).end();
      response.writeHead(200, { "content-type": "application/octet-stream", "content-length": fs.statSync(file).size });
      fs.createReadStream(file).pipe(response);
    } else if (index[url]) {
      asked.push(url);
      const { manifest, file, integrity, shasum } = index[url];
      const dist = { tarball: `${origin}/-/tarballs/${file}`, integrity, shasum };
      const packument = { name: url, "dist-tags": { latest: manifest.version }, versions: { [manifest.version]: { ...manifest, dist } } };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(packument));
    } else {
      response.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not found" }));
    }
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}/`, asked, close: () => server.close() }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const { url } = await serve(path.resolve(arg("--dir", path.join(root, "work", "mathlib-split", "registry"))), Number(arg("--port", 48731)));
  console.log(`serving ${url}  (in a project: echo '@zeroae:registry=${url}' > .npmrc)`);
}
