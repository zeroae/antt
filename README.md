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

The package adds two commands:

| Command | What it does |
|---|---|
| `antt init [NAME]` | Starts a project in the current folder, with the bundled library mounted as `std` and `native`. In a folder that has a project file, it only sets those two mounts again. |
| `antt home [lib\|docs\|native]` | Prints where the package is, or one folder in it. Start reading at `$(antt home docs)/primer.md`. |

A project names its libraries by path. `antt init` writes the path `.antt/lib`, a link to the bundled library, so the project file is the same on every machine. Git ignores the link: each `antt` command, the language server included, makes it where it is missing and points it at the package that runs. Commit `antt-project.json`, and a fresh clone checks with no setup.

The link follows whichever version of the package runs. To hold a project to one version, install the package in it (`npm install --save-dev @zeroae/antt`) before `npx antt init`: the path is then `node_modules/@zeroae/antt/lib`, and there is no link.

A project made by version 0.0.261219 or older has an absolute path; `antt init` in its folder replaces it.

The bundled library also has `reals`, `reals-classical`, `solver` and `native-text`, each a folder to mount by hand, such as `"reals": ".antt/lib/reals"`. Upstream's port of Mathlib (359 MB) is not included.

## Editors

`antt lsp --stdio` is a language server: diagnostics with each hole's goal, hover, go to definition, formatting and semantic tokens.

## Platforms

| Platform | Package |
|---|---|
| Linux x86-64 (glibc 2.35 or newer) | `@zeroae/antt-linux-x64` |
| Linux arm64 (glibc 2.35 or newer) | `@zeroae/antt-linux-arm64` |

Upstream tested AnTT on x86-64 Linux only. On another platform, build `antt` from upstream and set `ANTT_BINARY` to the executable: the launcher, the library and the docs work the same.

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
