# @zeroae/antt

An unofficial build of [AnTT](https://github.com/anthropics/rattle/tree/main/antt), the proof checker that Anthropic released with Rattle, packaged for npm. It is not made, published or supported by Anthropic.

One install gives you the `antt` executable (the checker, the formatter and the language server), its standard library and its docs. Nothing has to be cloned or compiled.

> [!WARNING]
> Upstream calls AnTT a research preview that is not maintained, and says it is not security audited. Do not use it to check text that you do not trust. This build changes nothing in it.

## Use

```sh
npm install -g @zeroae/antt     # or: npx @zeroae/antt ...

mkdir demo && cd demo
antt init                       # antt-project.json and src/Lib.antt, on the bundled library
antt check src                  # exit 0: no hole and no error
```

Every command of upstream's `antt` works as upstream documents it: `antt check`, `antt info`, `antt type`, `antt nf`, `antt fmt`, `antt lsp --stdio` and the rest. `antt help` lists them.

The package adds three commands:

| Command | What it does |
|---|---|
| `antt init [NAME]` | Starts a project in the current folder, mounting `std`, `native` and any installed npm AnTT library packages. In a folder that has a project file, it refreshes those mounts and keeps other mounts intact. |
| `antt home [lib\|docs\|native]` | Prints where the package is, or one folder in it. Start reading at `$(antt home docs)/primer.md`. |
| `antt mcp` | Serves the language server to MCP clients, as three tools. See [Agents](#agents). |

A project names its libraries by path. `antt init` writes the path `.antt/lib`, a link to the bundled library, so the project file is the same on every machine. Git ignores the link: each `antt` command, the language server included, makes it where it is missing and points it at the package that runs. Commit `antt-project.json`, and a fresh clone checks with no setup.

The link follows whichever version of the package runs. To hold a project to one version, install the package in it (`npm install --save-dev @zeroae/antt`) before `npx antt init`: the path is then `node_modules/@zeroae/antt/lib`, and there is no link. With pnpm, and npm's `--install-strategy=linked`, the path is the same, and an upgrade needs no new `antt init`. Where they keep the library outside the project, as for a package of a pnpm workspace, the path is the link `.antt/lib`.

A project made by version 0.0.261219 or older has an absolute path, and one made with pnpm or npm's linked layout by version 0.0.261222 or older has a path with the installed version in it; `antt init` in its folder replaces either.

The bundled library also has `reals`, `reals-classical`, `solver` and `native-text`, each a folder to mount by hand, such as `"reals": ".antt/lib/reals"`. Upstream's port of Mathlib (359 MB) is not included.

## Libraries (`antt` npm packages)

Third-party AnTT libraries such as [`@zeroae/antt-distributed`](https://www.npmjs.com/package/@zeroae/antt-distributed) can be installed through npm. `antt init` finds them and mounts them in `antt-project.json`; `antt check`, `antt lsp` and `antt mcp` make the links that those mounts need.

### Using with `npm` and `npx`

Three workflows are supported:

1. **Project-pinned (recommended for repos and CI):**
   ```sh
   npm install --save-dev @zeroae/antt @zeroae/antt-distributed
   npx antt init
   npx antt check src
   ```
   Because both packages live inside the project's `node_modules/`, `npx antt init` mounts them by relative path (`node_modules/@zeroae/antt/lib` and `node_modules/@zeroae/antt-distributed`) with no `.antt/` links and no writes inside `node_modules/`.

2. **Ephemeral `npx` (no local `node_modules/`):**
   ```sh
   npx -p @zeroae/antt -p @zeroae/antt-distributed antt init
   npx -p @zeroae/antt -p @zeroae/antt-distributed antt check src
   ```
   `npx -p` installs both packages into the same ephemeral `node_modules/` cache. The launcher discovers `@zeroae/antt-distributed` beside `@zeroae/antt`, writes `"distributed": ".antt/pkg/distributed"` in `antt-project.json`, and maintains the gitignored `.antt/pkg/distributed` symlink automatically.

3. **Global or monorepo parent install:**
   ```sh
   npm install -g @zeroae/antt @zeroae/antt-distributed
   antt init
   antt check src
   ```
   Packages installed globally or in an enclosing workspace's `node_modules/` are mounted as `.antt/pkg/<name>` and linked on every `antt` command. Nearest `node_modules/` wins over parent and global installs.

In an existing project, running `antt init` after installing a new library adds its mount without touching custom mounts (such as `"other": "../other"`). The mount of a package that you uninstall stays until you delete it.

### Publishing an AnTT library package

An npm package is discovered by `@zeroae/antt` when its `package.json` has an `"antt"` manifest. Declare `@zeroae/antt` in `"peerDependencies"` too, so that npm installs the library which the package mounts:

```json
{
  "name": "@zeroae/antt-distributed",
  "peerDependencies": {
    "@zeroae/antt": ">=0.0.261222"
  },
  "antt": {
    "format": 1,
    "libraries": {
      "distributed": "."
    }
  }
}
```

- `antt.libraries` maps each library name to its folder relative to the package root (containing `antt-project.json` and `src/`). Multi-library packages can list several entries.
- Inside the published package's `antt-project.json`, mount `std`/`native`/`solver` via the sibling peer dependency (`"std": "../antt/lib"` for scoped `@zeroae/*` packages, `"../@zeroae/antt/lib"` for unscoped packages, `"../../@zeroae/antt/lib"` for packages of another scope). That keeps `node_modules/` strictly read-only across npm, yarn, bun and pnpm.
- AnTT refuses two different `std` folders in one check. When something that a project mounts brings its own path to `@zeroae/antt/lib`, the launcher points `.antt/lib` at that same folder, in the project and in all that it mounts. Two projects that mount a third one but need different copies can be checked one at a time, not in one `antt lsp`.
- `antt init` leaves a package out, and says why, when mounting it would make every check fail: it mounts the project itself, it needs another copy of `@zeroae/antt` than what the project mounts already, or it mounts a path under `.antt/`, which the launcher does not make inside `node_modules/`.

### Editors and MCP with npm libraries

- **`antt lsp --stdio`** links `.antt/lib` and `.antt/pkg/<name>` for every project below the workspace when it starts. If you install a new npm library while the editor is open, restart the language server (or run `antt init` / `antt check`).
- **`antt mcp`** links `.antt/lib` and `.antt/pkg/<name>` dynamically on every tool call (`diagnostics`, `hover`, `definition`), including for projects or worktrees created after the server started.
- A fixed MCP config (`npx -y @zeroae/antt mcp`) links the libraries installed in the project's (or monorepo root's) `node_modules/`, with no per-repo MCP config changes. If a project has no local `node_modules/` and relies on ephemeral `npx -p`, pass the same `-p` packages in the MCP args (`["-y", "-p", "@zeroae/antt", "-p", "@zeroae/antt-distributed", "antt", "mcp"]`).

## Editors

`antt lsp --stdio` is a language server: diagnostics with each hole's goal, hover, go to definition, formatting and semantic tokens.

## Agents

`antt mcp` is an [MCP](https://modelcontextprotocol.io) server on standard input and output, for an agent whose harness starts no language server. Add it to the harness's MCP configuration:

```json
{
  "mcpServers": {
    "antt": {
      "command": "npx",
      "args": ["-y", "@zeroae/antt", "mcp"]
    }
  }
}
```

It keeps one `antt lsp` process and offers three tools, none of which changes a file:

| Tool | Arguments | Answer |
|---|---|---|
| `diagnostics` | `file` | Every diagnostic of the file: each error and warning, and each hole with its goal, as `file:line:column: severity: code: message`. |
| `hover` | `file`, `line`, and `column` or `name` | What the language server shows there: a name's type, or a hole's goal with its context. |
| `definition` | `file`, `line`, and `column` or `name` | The file, line and column where the name is defined. |

Lines and columns count as `antt check` prints them: from 1, a column in characters. A position that `antt check` or one of the tools prints can be given back as it is. With `name` in place of `column`, the server finds the name on the line, such as `sum` or the hole `?rest`, and answers for each place it stands there.

Each call answers for the files as they are on disk at that moment. A relative path is taken from the folder that the server was started in. The other commands, such as `antt check` and `antt info`, are not tools: an agent runs them in its shell.

## Platforms

| Platform | Package |
|---|---|
| Linux x86-64 (glibc 2.35 or newer) | `@zeroae/antt-linux-x64` |
| Linux arm64 (glibc 2.35 or newer) | `@zeroae/antt-linux-arm64` |
| macOS arm64 (built on macOS 15) | `@zeroae/antt-darwin-arm64` |

Upstream tested AnTT on x86-64 Linux only. On macOS, `antt` keeps no cache, so each run elaborates the library again, and `--process-memory` is not available. Windows has no build: upstream is written for Unix, and under WSL the Linux package works. On another platform, build `antt` from upstream and set `ANTT_BINARY` to the executable: the launcher, the library and the docs work the same.

## How it is built

[`upstream.json`](upstream.json) pins one commit of `anthropics/rattle`. For each platform, CI fetches that commit, builds `antt` with the Rust toolchain that upstream pins, and runs the tests in [`test/`](test) against the packages as npm would install them. A tag `v<version>` publishes them with npm provenance, which ties each package to the workflow run that built it.

Versions are `0.0.YYMMDD`: the UTC date of the release, so `0.0.261219` was cut on 19 December 2026. The first release, `0.0.0`, is the exception: it was published by hand, since npm lets a package trust a workflow only once the package exists. A new upstream commit and a fix to the packaging each take the date of their day, which allows one release a day. Set it with `npm version --no-git-tag-version 0.0.$(date -u +%y%m%d)`. npm has no place for a commit in a version, so each package names its commit in its description, in the `upstream` field of its `package.json` and in `UPSTREAM.json`.

Each Monday the [`update`](.github/workflows/update.yml) workflow runs [`scripts/update.mjs`](scripts/update.mjs), which compares the pin with upstream's newest commit. When AnTT's folder changed, it opens a pull request that moves the pin and sets the version, and starts the release workflow on that branch. It needs the repository setting "Allow GitHub Actions to create and approve pull requests".

```sh
./scripts/build.sh                                   # fetch upstream and build: about 15 minutes, 9 GiB
node scripts/assemble.mjs --checkout work/rattle \
  --binary linux-arm64=work/rattle/antt/target/release/antt
npm test
```

`@zeroae/antt` is laid out like upstream's `antt/` folder (`lib/`, `docs/`, `third_party/`), so the paths in upstream's docs hold inside it. Upstream links ported files into place from `third_party/`; the package holds copies, since npm drops links.

## License

AnTT is Copyright 2026 Anthropic PBC, under the Apache License 2.0. The package carries upstream's `LICENSE`, `NOTICE` and `NOTICE.md`, and under `third_party/` the license file of each project that `NOTICE.md` names. The launcher and the scripts of this repository are under the Apache License 2.0 as well.
