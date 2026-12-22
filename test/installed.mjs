// What the tests of the packed packages share: where dist/ is, and how a tarball is installed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DIST = path.join(ROOT, "dist");
export const PLATFORM = `${process.platform}-${process.arch}`;
export const ready = fs.existsSync(path.join(DIST, `antt-${PLATFORM}`, "bin", "antt"));
export const skip = ready ? false : `no dist/antt-${PLATFORM}: run npm run assemble with --binary ${PLATFORM}=<antt>`;

// Packs dist/<folder> into `tmp` and unpacks the tarball as node_modules/@zeroae/<folder> under `prefix`.
export function install(tmp, prefix, folder) {
  const tarball = execFileSync("npm", ["pack", "--silent", "--pack-destination", tmp, path.join(DIST, folder)], {
    encoding: "utf8",
  }).trim().split("\n").pop();
  const to = path.join(prefix, "node_modules", "@zeroae", folder);
  fs.mkdirSync(to, { recursive: true });
  execFileSync("tar", ["-xzf", path.join(tmp, tarball), "-C", to, "--strip-components=1"]);
  return to;
}
