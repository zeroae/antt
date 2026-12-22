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

function chmodTree(dir, mode) {
  if (fs.lstatSync(dir).isSymbolicLink()) return;
  if (mode & 0o200) fs.chmodSync(dir, mode);
  if (fs.lstatSync(dir).isDirectory()) for (const entry of fs.readdirSync(dir)) chmodTree(path.join(dir, entry), mode);
  fs.chmodSync(dir, mode);
}

// Installs a third-party AnTT library as node_modules/<npmName> under `prefix`. With a test context
// `t` it is read-only until the test ends.
export function installLibrary(prefix, lib, { npmName = `@zeroae/antt-${lib}`, mounts, t } = {}) {
  const dir = path.join(prefix, "node_modules", npmName);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: npmName,
      version: "0.1.0",
      peerDependencies: { "@zeroae/antt": ">=0.0.0" },
      antt: { format: 1, libraries: { [lib]: "." } },
    }),
  );
  fs.writeFileSync(
    path.join(dir, "antt-project.json"),
    JSON.stringify({
      name: lib,
      mounts: mounts ?? { std: "../antt/lib", native: "../antt/lib/native" },
      "native-extensions": ["nat"],
    }),
  );
  fs.writeFileSync(
    path.join(dir, "src", "Lib.antt"),
    "from std.Path use refl, ◌≡◌\n\npub extra_id : (A : Type 0) → A ≡ A\nextra_id A = refl\n",
  );
  if (t) {
    chmodTree(dir, 0o555);
    t.after(() => chmodTree(dir, 0o755));
  }
  return dir;
}
