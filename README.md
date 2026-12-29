# [Codependence](https://jeffry.in/codependence/)

[![npm version](https://img.shields.io/npm/v/codependence.svg)](https://www.npmjs.com/package/codependence)
[![npm downloads](https://img.shields.io/npm/dm/codependence.svg)](https://www.npmjs.com/package/codependence)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/yowainwright/codependence/badge)](https://scorecard.dev/viewer/?uri=github.com/yowainwright/codependence)
[![codecov](https://codecov.io/gh/yowainwright/codependence/branch/main/graph/badge.svg)](https://codecov.io/gh/yowainwright/codependence)

**One configuration for every package manager.**

**Codependence** checks and updates dependencies across package managers for Node, Python, Go, and Rust. It also supports Docker, GitHub Actions, and Helm.

This means you control how you update and why you update dependenceis. Versus other tools, Codependence caters to a project's context vs a dependency's context. 

Install the CLI with [npm or Homebrew](#install).

---

## Main use case

**Keep selected packages unchanged and update the rest**

Suppose a project must stay on React `^19.0.0`, but its other dependencies should keep moving. Configure its package manager in `.codependencerc`:

```diff
{
  "config": {
    "app": {
      "path": "package.json",
      "manager": "pnpm",
+      "mode": "precise",
+      "codependencies": ["react"]
    }
  }
}
```

Here, `mode: "precise"` checks the other packages and leaves React's declaration unchanged. React stays written as `^19.0.0` in `package.json`; that is still a version range, not an exact installed version.

After adding `"update": "codependence --update"` to `package.json` as shown in
[Configuration](#configuration), run:

```sh
npm run update
```

React stays pinned while lodash updates:

```diff
 "dependencies": {
   "react": "^19.0.0",
-  "lodash": "^4.17.20"
+  "lodash": "^4.17.21"
 }
```

The same package manager configuration runs locally in scripts or in CI.
See more [recipes below](#recipes)!

---

## Install

<!-- installation commands matching package.json name and the Homebrew release workflow -->

### Runtime support

Codependence officially supports Node.js 24 and newer.

Node.js 20 and 22 are best-effort compatible: the CLI may work there, and CI runs
non-blocking smoke checks, but failures below Node.js 24 do not block releases.

via npm in the project

```sh
npm install codependence
```

For direct CLI use:

```sh
npm install --global --ignore-scripts codependence
```

or via brew

```sh
brew install yowainwright/tap/codependence
```

It is a top priority to make this official to brew as quickly as possible for your security benefit!

---

## Configuration

<!-- init command behavior from src/cli/index.ts -->

```diff
{
+  "scripts": {
+    "init": "codependence init",
+    "update": "codependence --update"
+  }
}
```

```sh
npm run init
```

That's it!

### What `init` does

1. Finds package manifests.
2. Prompts you to configure package managers and choose where to run updates.
3. Creates a configuration or updates named `config` entries.

> [!NOTE]
> Use `init config [directory]` for configuration only and `init actions` to generate GitHub Actions workflows.
>
> `init` updates named `config` entries. It rejects flat dependency settings and `targets` configurations; edit those manually or convert them to named `config` entries first.
>
> For a new setup with only a root `package.json`, it writes a `codependence` object there.
> Other setups get `.codependencerc`. If `package.json` is present, `init` adds a path to that file:

```diff
{
+  "codependence": "./.codependencerc"
}
```

The config path is relative to manifest files, e.g. `package.json`.
Each entry in `config` represents one manifest and requires `path` and `manager`; `name` is optional.

> [!NOTE]
> Editors can use the published [configuration schema][configuration-schema] for validation and completion.

[configuration-schema]: https://unpkg.com/codependence/src/config/schema.json

## Seemless Maintenance

Once your package managers are configured, all that's left is maintenance. AKA

```sh
npm run update
```

That's it but readme below for how you can be more nuanced about maintenance below!

---

## CLI

Codependence, although it can be used with Node.js, or only ci, is a CLI-first tool for package managers.

The direct commands below assume the global npm or Homebrew install shown above.

> Run `codependence --help` for every option.

### Exit status

| Code | Meaning |
| --- | --- |
| `0` | Check passed or update completed. |
| `1` | A check or dry run found updates. |
| `2` | Configuration or execution error. |

<!-- CLI command and options from src/cli/constants.ts -->

### Init

Codependence consists of just 1 commands, `init`.

```sh
Usage: codependence [command] [options]

Commands:
  init [directory]                  Run guided project setup
  init config [directory]           Create or update configuration only
  init actions [managers...]        Generate GitHub Actions workflows
```

Init has sub commands and there are options but that's it.
This also hopefully feels pretty simple and understantable.

### Option Reference

Configuration can live in `package.json` or a referenced `.codependencerc`.
Use CLI flags for execution choices such as checking, updating, and output formatting.

| Option | What it selects |
| --- | --- |
| `--config <file>` | Read this configuration file. |
| `--searchPath <directory>` | Start looking here for configuration. |
| `--rootDir <directory>` | Resolve manifest file patterns from here. |

From the repository root, `--searchPath packages/web` looks in that directory and its parents for configuration. The loaded configuration decides which manifests are checked. Paths in named `config` entries are relative to the configuration file.

### From package managers to updates

The config identifies each package manager, its manifest, and which packages to update.
The CLI decides whether to check, preview, or write the result.

`.codependencerc`:

```diff
{
  "config": {
    "web": {
      "path": "package.json",
      "manager": "pnpm",
+      "codependencies": [{ "lodash": "4.17.21" }]
    }
  }
}
```

Check dependencies and save a machine-readable report. The manifest is unchanged:

```sh
codependence --format json --outputFile dependency-report.json
```

The report describes the result and exit status:

```json
{
  "status": "outdated",
  "exitCode": 1,
  "dependencies": [
    {
      "package": "lodash",
      "current": "4.17.20",
      "latest": "4.17.21",
      "isPinned": true,
      "severity": "patch",
      "canAutoUpdate": true
    }
  ],
  "summary": {
    "totalPackages": 1,
    "outdated": 1,
    "upToDate": 0
  }
}
```

The actual report also includes a runtime-dependent `duration` value. `isPinned` means the package is listed in `codependencies`; `mode` determines whether it can be updated.

Apply these updates with `--update`:

```sh
codependence --update
```

The approved manifest entry changes as follows:

```diff
-  "lodash": "4.17.20"
+  "lodash": "4.17.21"
```

Use `--dryRun` with `--update` to show that change without writing it:

```sh
codependence --update --dryRun
```

```diff
{
+  "update": true,
+  "dryRun": true
}
```

The same package manager configuration can run in GitHub Actions. The workflow reads `.codependencerc`
and turns the update result into a pull request:

```yaml
name: Update dependencies

on:
  schedule:
    - cron: "0 9 * * 1"
  workflow_dispatch:

jobs:
  dependencies:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: yowainwright/codependence@v1
        with:
          targets: pnpm
          version: 11.21.0
          pull-request: true
          token: ${{ secrets.CODEPENDENCE_TOKEN }}
          post-update-command: pnpm install
```

---

#### `config`

> Type: **`Record<string, CodependenceManifest>`**

<!-- manifest config shape from src/types.ts and src/config/index.ts -->

Each key identifies one manifest. Every entry requires a direct `path` and a
`manager`; `name` is optional. These settings apply only to that manifest.

```diff
{
+  "config": {
+    "web": {
+      "name": "@project/web",
+      "path": "packages/web/package.json",
+      "manager": "pnpm",
+      "codependencies": ["typescript"]
+    },
+    "actions": {
+      "path": ".github/workflows/update.yml",
+      "manager": "github-actions",
+      "mode": "precise"
+    }
+  }
}
```

---

#### `codependencies`

> Type: **`Array<string | Record<string, string>>`**
> Default: `undefined`

Lists packages for the selected package manager. In `verbose` mode, only listed packages are checked and can be updated. In `precise` mode, listed declarations stay unchanged and the other packages are checked and can be updated.

A name such as `"react"` selects a package. In `verbose` mode, an object such as `{ "lodash": "4.17.21" }` chooses the target version. For Node manifests, a numeric target preserves the existing prefix except `<` and `>`, which are removed. For example, `^4.17.20` becomes `^4.17.21`, while `<2.0.0` with target `3.0.0` becomes `3.0.0`. An explicit range such as `{ "react": "^19.0.0" }` is used as written.

To leave a package unchanged, list its name with `mode: "precise"`. A version range is not an exact installed version. The package manager's lockfile records the resolved versions.

```diff
{
+  "codependencies": ["lodash", { "react": "^19.0.0" }]
}
```

Check or update only listed packages:

```diff
{
+  "mode": "verbose",
+  "codependencies": ["lodash"],
+  "update": true
}
```

```sh
codependence --mode verbose --codependencies lodash --update
```

```diff
 "dependencies": {
-  "lodash": "^4.17.20",
+  "lodash": "^4.17.21",
   "react": "^19.0.0"
 }
```

Pin listed packages and update the rest:

```diff
{
+  "mode": "precise",
+  "codependencies": ["react"],
+  "update": true
}
```

```sh
codependence --mode precise --codependencies react --update
```

```diff
 "dependencies": {
   "react": "^19.0.0",
-  "lodash": "^4.17.20"
+  "lodash": "^4.17.21"
 }
```

> [!NOTE]
> `--codependencies` accepts package names. Use config when a package needs an exact version or range.

---

#### Manifest fields

Define the manifest file, package manager, and optional `name`.

```diff
{
+  "config": {
+    "web": {
+      "path": "packages/web/package.json",
+      "manager": "pnpm",
+      "name": "@project/web"
+    }
+  }
}
```

---

#### `update`

> Type: **`boolean`**
> Default: `false`

Applies approved dependency changes to manifest files. When `false`, Codependence only checks and reports.

```diff
{
+  "update": true
}
```

Run the same behavior from the CLI:

```sh
codependence --update
```

For Node projects, `--update` edits `package.json`. Run your package manager afterward to install dependencies and refresh the lockfile. For pnpm:

```sh
pnpm install
```

With `mode: "precise"`, listed declarations stay unchanged and other packages can update.

```diff
{
+  "mode": "precise",
+  "codependencies": ["react"],
+  "update": true
}
```

```diff
 "dependencies": {
   "react": "^19.0.0",
-  "lodash": "^4.17.20"
+  "lodash": "^4.17.21"
 }
```

> [!NOTE]
> Use `dryRun: true` or `--dryRun` to preview the same update without writing files.

---

#### `rootDir`

> Type: **`string`**
> Default: `"./"`

Set the manifest search directory. The default is `"./"`.

```diff
{
+  "rootDir": "packages/web"
}
```

---

#### `ignore`

> Type: **`Array<string>`**

Provide glob patterns to skip. An explicit array replaces the default ignores.

```diff
{
+  // Replaces the default ignore patterns.
+  "ignore": ["examples/**", "fixtures/**"]
}
```

---

#### `debug`

> Type: **`boolean`**
> Default: `false`

Enable diagnostic logging. The default is `false`.

```diff
{
+  "debug": true
}
```

---

#### `silent`

> Type: **`boolean`**
> Default: `false`

Suppress normal output while preserving errors. The default is `false`.

```diff
{
+  "silent": true
}
```

---

#### `--config`

> Type: **`string`**
> Default: `undefined`

Use a specific configuration file instead of auto-discovery.

```sh
codependence --config ./config/.codependencerc
```

---

#### `searchPath`

> Type: **`string`**
> Default: `undefined`

Set where configuration discovery starts.

```sh
codependence --searchPath ./services/api
```

---

#### `yarnConfig`

> Type: **`boolean`**
> Default: `false`

Enable Yarn configuration support. The default is `false`.

```sh
codependence --yarnConfig
```

---

#### `permissive`

> Type: **`boolean`**
> Default: `undefined`

Compatibility form of `mode: "precise"`. Listed declarations stay unchanged; other packages are checked and can be updated.

```diff
{
+  "permissive": true,
+  "codependencies": ["react"],
+  "update": true
}
```

Run the same behavior from the CLI:

```sh
codependence --permissive --codependencies react --update
```

The listed package stays unchanged while unlisted packages can update:

```diff
 "dependencies": {
   "react": "^19.0.0",
-  "lodash": "^4.17.20"
+  "lodash": "^4.17.21"
 }
```

> [!NOTE]
> Prefer `mode: "precise"` in new config. `permissive` remains supported for compatibility.

---

#### `level`

> Type: **`"patch" | "minor" | "major"`**
> Default: `"major"`

Limits how far an approved update can move. `patch` stays within the same minor version, `minor` stays within the same major version, and `major` allows any version change.

```diff
{
+  "level": "minor",
+  "update": true
}
```

Run the same behavior from the CLI:

```sh
codependence --level minor --update
```

With `level: "minor"`, a minor update can apply:

```diff
 "dependencies": {
-  "example-lib": "^1.2.0"
+  "example-lib": "^1.3.0"
 }
```

This update level skips major updates:

```diff
 "dependencies": {
   "example-lib": "^1.2.0"
 }
```

> [!NOTE]
> Exact-version providers can ignore semver level gates when their versions do not follow semver.

---

#### `mode`

> Type: **`"verbose" | "precise"`**
> Default: inferred from `codependencies` and `permissive`

Controls which packages are checked and, with `--update`, updated.

| Mode | Packages checked and eligible for updates |
| --- | --- |
| `verbose` | Only packages listed in `codependencies` |
| `precise` | Other packages; listed declarations stay unchanged |

`--mode verbose` selects packages. The separate `--verbose` flag adds logging without changing the selection. `--permissive` is the compatibility spelling of `--mode precise`.

```diff
{
+  "mode": "verbose"
}
```

Use `verbose` to update only the listed package:

```diff
{
+  "mode": "verbose",
+  "codependencies": ["lodash"],
+  "update": true
}
```

```sh
codependence --mode verbose --codependencies lodash --update
```

```diff
 "dependencies": {
-  "lodash": "^4.17.20",
+  "lodash": "^4.17.21",
   "react": "^19.0.0"
 }
```

Use `precise` to leave the listed declaration unchanged and update the rest:

```diff
{
+  "mode": "precise",
+  "codependencies": ["react"],
+  "update": true
}
```

```sh
codependence --mode precise --codependencies react --update
```

```diff
 "dependencies": {
   "react": "^19.0.0",
-  "lodash": "^4.17.20"
+  "lodash": "^4.17.21"
 }
```

> [!NOTE]
> By default, omitting `codependencies` checks all packages (`precise`). An empty list (`[]`) checks none (`verbose`).

---

#### `dryRun`

> Type: **`boolean`**
> Default: `false`

Shows what `update` would change without writing manifest or lockfile changes.

```diff
{
+  "update": true,
+  "dryRun": true
}
```

Run the same behavior from the CLI:

```sh
codependence --update --dryRun
```

Previewing an update reports the same candidate change without applying it:

```diff
 "dependencies": {
   "react": "^19.0.0",
-  "lodash": "^4.17.20"
+  "lodash": "^4.17.21"
 }
```

---

#### `interactive`

> Type: **`boolean`**
> Default: `false`

Prompts you to choose which update candidates to apply. It only runs with `update: true`; `dryRun` skips the prompt because no files are written.

CLI updates in an interactive terminal also ask for confirmation before applying potentially breaking major-version changes. The confirmation defaults to no; declining skips those packages while allowing minor and patch updates. This confirmation is skipped in CI, with piped input or output, and with `--quiet`, `--silent`, structured output, or `--dryRun`. Node API calls keep their existing behavior.

```diff
{
+  "update": true,
+  "interactive": true
}
```

Run the same behavior from the CLI:

```sh
codependence --update --interactive
```

The CLI prompts for the packages to update:

```txt
Select packages to update:
```

Selected packages update; unselected packages stay unchanged.

```diff
 "dependencies": {
-  "lodash": "^4.17.20",
+  "lodash": "^4.17.21",
   "react": "^19.0.0"
 }
```

---

#### `watch`

> Type: **`boolean`**
> Default: `false`

Runs Codependence continuously from the CLI. It checks immediately, then re-checks the configured targets every 30 seconds until stopped.

```diff
{
+  "watch": true
}
```

Run the same behavior from the CLI:

```sh
codependence --watch
```

Watch mode prints the active loop and each check result:

```txt
Watch mode enabled - checking every 30 seconds...
Press Ctrl+C to stop

[10:15:30 AM] Checking dependencies...
All dependencies checked (10:15:30 AM)
```

If a check is still running when the next interval starts, Codependence skips that interval.

---

#### `noCache`

> Type: **`boolean`**
> Default: `false`

Bypasses the in-memory version cache for registry lookups. Use it when you need fresh dependency metadata during a run.

```diff
{
+  "noCache": true
}
```

Run the same behavior from the CLI:

```sh
codependence --noCache
```

The check resolves versions from the provider instead of reusing cached results:

```txt
No cache hits (first run)
```

---

#### `format`

> Type: **`"json" | "markdown" | "table"`**
> Default: `undefined`

Controls structured CLI output. When set, Codependence prints the selected format instead of the normal spinner output.

```diff
{
+  "format": "json"
}
```

Run the same behavior from the CLI:

```sh
codependence --format json
```

JSON output includes the status, exit code, dependency list, and summary:

```json
{
  "status": "outdated",
  "exitCode": 1,
  "dependencies": [
    {
      "package": "lodash",
      "current": "4.17.20",
      "latest": "4.17.21",
      "isPinned": true,
      "severity": "patch",
      "canAutoUpdate": true
    }
  ],
  "summary": {
    "totalPackages": 1,
    "outdated": 1,
    "upToDate": 0
  }
}
```

Use `markdown` for PR comments and `table` for terminal-readable output.

---

#### `outputFile`

> Type: **`string`**
> Default: `undefined`

Writes formatted output to a file instead of stdout. Use it with `format`.

```diff
{
+  "format": "json",
+  "outputFile": "dependency-report.json"
}
```

Run the same behavior from the CLI:

```sh
codependence --format json --outputFile dependency-report.json
```

The CLI writes the report and prints the destination:

```txt
Output written to dependency-report.json
```

---

## CI

<!-- generated workflow behavior from src/cli/index.ts -->

### GitHub Actions

The GitHub Action runs the same package manager configuration as the CLI from a workflow.

#### `init actions [managers...]`

> Type: **`command`**
> Default: all configured manager areas

Generates scheduled workflow files from the configured manifests. Existing generated files are preserved unless `--force` is provided.

```sh
codependence init actions
```

The command creates stable workflow files for Node, Python, Go, Rust, Docker, and infrastructure targets such as GitHub Actions and Helm. Docker gets its own `update-dependencies/docker` pull-request branch.

#### `uses: yowainwright/codependence@v1`

> Type: **`GitHub Action`**
> Default: check mode

Uses the configured package managers without repeating their settings in workflow YAML.

```yaml
- uses: actions/checkout@v4
- uses: yowainwright/codependence@v1
```

If dependencies are outdated, the action fails by default and sets `outdated`.

```yaml
outdated: "true"
```

<!-- partial update and pull request inputs from action.yml -->

#### `targets`

> Type: **`Array<ConfiguredManager>`**
> Default: `undefined`

Limits the action to configured manager targets. Versioned targets need an exact tool version unless a Node package-manager version can be inferred from `package.json`. All configured managers are accepted, including `pip`, `pipenv`, `poetry`, and `conda`. Pip and Conda have no standard lockfile in Codependence; set `lockfile: false` for those targets or configure a custom lockfile.

```diff
 - uses: yowainwright/codependence@v1
   with:
+    targets: pnpm
+    version: 11.21.0
```

#### `version`

> Type: **`string | Record<"bun" | "bundler" | "npm" | "pnpm" | "yarn" | "go" | "rust" | "uv" | "pip" | "pipenv" | "poetry" | "conda", string>`**
> Default: inferred for Node package managers when possible

Pins the tool version installed before Codependence runs. Use one exact version for one versioned target, or `manager=version` entries for multiple targets.

```diff
 - uses: yowainwright/codependence@v1
   with:
+    targets: |
+      bun
+      go
+    version: |
+      bun=1.3.14
+      go=1.24.5
```

Invalid or missing versions fail before dependency checks run.

```txt
::error::pnpm requires an exact version
```

#### `with: Partial<Options>`

> Type: **`Partial<Options>`**
> Default: CLI defaults

The action forwards configuration inputs to the CLI, including `codependencies`, `config`, `files`, `update`, `dryRun`, `permissive`, `mode`, `level`, `language`, `rootDir`, `ignore`, `silent`, `debug`, `yarnConfig`, `noCache`, `format`, `outputFile`, and `lockfile`.

```diff
 - uses: yowainwright/codependence@v1
   with:
+    mode: precise
+    codependencies: react
+    update: true
```

This holds `react` back and updates the rest:

```diff
 "dependencies": {
   "react": "^19.0.0",
-  "lodash": "^4.17.20"
+  "lodash": "^4.17.21"
 }
```

#### `pull-request`

> Type: **`"true" | "false"`**
> Default: `"false"`

Creates or updates a stable pull request for the selected targets. PR mode requires `schedule` or `workflow_dispatch`, `targets`, `token`, `post-update-command`, and a clean checkout.

```diff
 - uses: yowainwright/codependence@v1
   with:
+    targets: go
+    version: 1.24.5
+    pull-request: true
+    token: ${{ secrets.CODEPENDENCE_TOKEN }}
+    post-update-command: go mod tidy
```

The action exposes the created or updated pull request URL:

```yaml
pull-request-url: "https://github.com/org/repo/pull/123"
```

#### `token` / `branch-prefix` / `draft`

> Type: **`{ token?: string; "branch-prefix"?: string; draft?: "true" | "false" }`**
> Default: `undefined` for `token`, `"update-dependencies"` for `branch-prefix`, `"false"` for `draft`

Configures pull-request creation. `token` must be a fine-grained PAT; `branch-prefix` controls the stable update branch; `draft` creates the pull request as a draft.

```diff
 - uses: yowainwright/codependence@v1
   with:
+    token: ${{ secrets.CODEPENDENCE_TOKEN }}
+    branch-prefix: update-dependencies
+    draft: true
```

#### `post-update-command`

> Type: **`string`**
> Default: `undefined`

Runs after dependency files are edited in PR mode. Use it to regenerate lockfiles and any committed derived files.

```diff
 - uses: yowainwright/codependence@v1
   with:
+    post-update-command: pnpm install
```

#### `dockerhub-*` / `ghcr-*`

> Type: **`Partial<Record<"dockerhub-username" | "dockerhub-token" | "ghcr-username" | "ghcr-token", string>>`**
> Default: `undefined`

Private Docker Hub images use `dockerhub-username` and `dockerhub-token`. Private GHCR images use `ghcr-username` and `ghcr-token`.

```diff
 - uses: yowainwright/codependence@v1
   with:
+    targets: docker
+    dockerhub-username: ${{ vars.DOCKERHUB_USERNAME }}
+    dockerhub-token: ${{ secrets.DOCKERHUB_TOKEN }}
+    ghcr-username: ${{ github.actor }}
+    ghcr-token: ${{ secrets.GITHUB_TOKEN }}
```

#### `fail-on-outdated`

> Type: **`"true" | "false"`**
> Default: `"true"`

Controls whether outdated dependencies fail the workflow. Set it to `false` when a later workflow step reads the `outdated` output.

```diff
 - uses: yowainwright/codependence@v1
+  id: deps
   with:
+    fail-on-outdated: false
```

The action can report outdated dependencies without failing the job:

```yaml
outdated: "true"
```

#### `outdated` / `pull-request-url`

> Type: **`{ outdated: "true" | "false"; "pull-request-url"?: string }`**
> Default: `undefined`

The action exposes `outdated` for dependency status and `pull-request-url` when PR mode creates or updates a pull request.

```yaml
steps.deps.outputs.outdated: "true"
steps.deps.outputs.pull-request-url: "https://github.com/org/repo/pull/123"
```

See the [GitHub Action guide](.github/ACTION.md) for lockfile requirements and PAT permissions.

---

## JavaScript server-side API

The Node API checks and updates dependencies for the same package managers from JavaScript or TypeScript.

For Java, `checkFiles`, `codependence`, and `script` accept `JavaCheckFiles` with
`language: "java"` and an optional `packageManager` of `"maven"` or `"gradle"`.

#### `checkFiles(options?: CheckFiles)`

> Type: **`(options?: CheckFiles) => Promise<VersionDiff[] | void>`**
> Default: `{}`

Checks the selected manifests. It throws when dependencies are out of date unless `format` or `deferFailure` is set.

```diff
 import { checkFiles } from "codependence";

 const diffs = await checkFiles({
+  mode: "verbose",
+  codependencies: ["lodash"],
+  format: "json",
 });
```

When diffs are collected, the call returns `VersionDiff[]`.

```ts
[
  {
    package: "lodash",
    current: "4.17.20",
    latest: "4.17.21",
    isPinned: true,
    willUpdate: false,
  },
];
```

#### `codependence(options?: CheckFiles)`

> Type: **`typeof checkFiles`**
> Default: `{}`

Alias for `checkFiles`. Use it to check or update dependencies across configured package managers.

```diff
 import { codependence } from "codependence";

 await codependence({
+  mode: "precise",
+  codependencies: ["react"],
+  update: true,
 });
```

This holds `react` back and writes the allowed update:

```diff
 "dependencies": {
   "react": "^19.0.0",
-  "lodash": "^4.17.20"
+  "lodash": "^4.17.21"
 }
```

#### `script(options?: CheckFiles)`

> Type: **`(options?: CheckFiles) => Promise<void>`**
> Default: `{}`

Runs `checkFiles` and resolves without rethrowing `checkFiles` failures. Use `checkFiles` directly when the caller needs to handle failures.

```diff
 import { script } from "codependence";

 await script({
+  codependencies: ["lodash"],
 });
```

#### `schema`

> Type: **`object`**
> Default: Codependence JSON schema

Exports the configuration schema used by Codependence.

```ts
import { schema } from "codependence";
```

#### `onProgress`

> Type: **`(current: number, total: number, packageName: string) => void`**
> Default: `undefined`

Receives version-resolution progress while package metadata is fetched.

```diff
 await checkFiles({
+  codependencies: ["lodash", "react"],
+  onProgress: (current, total, packageName) => {
+    process.stdout.write(`${current}/${total} ${packageName}\n`);
+  },
 });
```

#### `deferFailure`

> Type: **`boolean`**
> Default: `false`

Returns outdated diff data without throwing immediately. Pair it with `format` when the caller needs machine-readable results.

```diff
 const diffs = await checkFiles({
+  codependencies: ["lodash"],
+  format: "json",
+  deferFailure: true,
 });
```

---

## Recipes

Read below to see different ways Codependence might help you!

### Check deps _without_ a config

Pass package names to `--codependencies` for a temporary check. Put target versions or ranges in `.codependencerc`:

```sh
codependence --codependencies lodash fs-extra
```

### Match packages by name

Use `*` at the end of a package name to match a group:

```sh
codependence --codependencies '@foo/*' --update
```

### Keep selected packages unchanged and update the rest

List the packages whose manifest declarations should stay unchanged

```sh
codependence --mode precise --codependencies react lodash --update
```

### Configure multiple manifests

You can configure multiple project manifests with one or more Codependence configuration files.

1. Use a skey for each manifest.
2. `name` can distinguish manifests in the same directory.

```diff
{
  "config": {
    "web": {
      "name": "@project/web",
      "path": "packages/web/package.json",
      "manager": "pnpm",
      "mode": "precise"
-    }
+    },
+    "api": {
+      "path": "services/api/go.mod",
+      "manager": "go",
+      "mode": "precise"
+    }
  }
}
```

---

## Package managers and supported files

Use the `manager` value for each entry in `.codependencerc`. Package managers update package manifests; the other supported tools update version references in their own files.

### Package managers

| Project | `manager` values | Manifest files | Status |
| --- | --- | --- | --- |
| Node.js | [npm](https://www.npmjs.com/), [pnpm](https://pnpm.io/), [yarn](https://yarnpkg.com/), [bun](https://bun.sh/) | `package.json` | Supported |
| Python | [pip](https://pip.pypa.io/), [Pipenv](https://pipenv.pypa.io/) (`pipenv`), [Poetry](https://python-poetry.org/) (`poetry`), [uv](https://docs.astral.sh/uv/), [Conda](https://conda.org/) (`conda`) | `requirements.txt`, `Pipfile`, `pyproject.toml`, `environment.yml` | Experimental |
| [Go](https://go.dev/) | `go` | `go.mod` | Experimental |
| [Rust (Cargo)](https://doc.rust-lang.org/cargo/) | `rust` | `Cargo.toml` | Experimental |
| [Ruby (Bundler)](https://bundler.io/) | `bundler` | `Gemfile`, `gems.rb` | Experimental |
| Java | [Maven](https://maven.apache.org/) (`maven`), [Gradle](https://gradle.org/) (`gradle`) | `pom.xml`, `gradle/libs.versions.toml`, `build.gradle`, `build.gradle.kts` | Experimental |

Bundler requires Ruby 3.3+ and Bundler on `PATH`. It uses native Bundler evaluation,
configured gem sources and credentials, Ruby requirement semantics, and Prism syntax
locations when editing Gemfiles. When a lockfile exists, checks use its resolved
versions. Updates regenerate `Gemfile.lock` or `gems.locked` with `bundle lock`, without
installing gems; a failed resolution restores the original manifests and lockfile.

```json
{
  "targets": [
    { "manager": "bundler", "mode": "precise" }
  ]
}
```

Use `--language ruby` for a one-off check. Set `lockfile: false` for manifest-only
updates. Local checks evaluate the project's Gemfile as Bundler does; remote
onboarding reads syntax without executing Ruby. Computed declarations that cannot
be safely rewritten produce an error before any files change.
Static onboarding reports when computed gem names, `eval_gemfile`, or `gemspec`
need local Bundler evaluation. For multiple Gemfiles with conflicting versions
from different sources, configure separate targets so each policy retains its source.

For generated Actions, `--version bundler=2.6.9` pins Bundler. Declare Ruby 3.3+
in the target's `.ruby-version`, `.tool-versions`, or `mise.toml`; `ruby/setup-ruby`
reads that file. Its default working directory follows the Action's `rootDir` input.
Generated workflows set `ruby-working-directory` to the Gemfile directory without
overriding the dependency policy. Bundler targets in different directories require
separate generated workflows.

Java is opt-in. Use `codependence --language java` or `checkFiles({ language: "java" })`
when the selected files use a single build tool. For repositories with both Maven
and Gradle, configure separate targets. Guided setup skips Java files.

Codependence looks up `groupId:artifactId` on Maven Central without running a JDK,
Maven, or Gradle. An explicit version pin skips the lookup.

```json
{
  "targets": [
    { "manager": "maven", "mode": "precise" },
    { "manager": "gradle", "mode": "verbose", "codependencies": ["com.google.guava:guava"] }
  ]
}
```

- `maven` scans root and nested `pom.xml` files, skipping `target/` by default.
  It reads external parents, dependencies, dependency management, plugins, plugin
  dependencies, and extensions. Test and provided scopes, plugins, and extensions
  count as dev dependencies. A version can reference a property in the same POM.
  If a profile overrides a property used by a top-level dependency, Codependence
  blocks edits to that property because it cannot determine which profiles are active.
  It also blocks edits to child properties referenced by a local ancestor.
  Even for a child-only scan, Maven's `relativePath` (default `../pom.xml`) protects
  matching local parents. An empty `<relativePath/>` disables the lookup.
- `gradle` reads libraries in `gradle/libs.versions.toml`, including `version.ref`,
  and literal coordinates in common dependency declarations such as
  `implementation("group:artifact:1.0")` in `build.gradle` and `build.gradle.kts`.
  Test configurations count as dev dependencies. To refresh `gradle.lockfile`,
  run the [Gradle tasks that resolve your dependencies with `--write-locks`](https://docs.gradle.org/current/userguide/dependency_locking.html#generating_and_updating_dependency_locks).
- Latest versions stay in the current version's qualifier family, so `32.1.3-jre`
  moves to the newest `-jre` release, never `-android`. Pre-releases such as
  `-M1`, `-RC1`, `-beta`, and `-SNAPSHOT` are skipped unless the current version is
  one. In interactive mode, selecting the `-jre` update leaves an unselected
  `-android` version unchanged.
- Missing versions (BOM or parent managed), ranges, dynamic versions (`1.+`),
  interpolated values, and properties defined outside the file are left unchanged.
  Artifacts not on Maven Central, such as internal artifacts, are skipped.
- A shared Maven property or Gradle version key can change only when all its
  consumers agree. An excluded dependency, inherited reference, or catalog plugin
  using that key can block the edit. Dry runs and updates validate all proposed
  edits in each target before writing any file in that target.

Python requirements updates preserve comments, markers, hashes, and include directives. Unversioned and URL-based requirements are left unchanged. After updating manifests, regenerate ecosystem lockfiles with their native package managers.

### Other supported files

| Tool or file | `manager` value | What Codependence updates | Status |
| --- | --- | --- | --- |
| [Docker](https://www.docker.com/) | `docker` | Base image references in `Dockerfile` | Experimental |
| Compose | `compose` | Explicit service image tags in `compose.yaml`, `compose.yml`, `docker-compose.yaml`, or `docker-compose.yml` | Experimental |
| [GitHub Actions](https://github.com/features/actions) | `github-actions` | Action references in workflow YAML | Experimental |
| CircleCI | `circleci` | Orb versions and executor images in `.circleci/config.yml` or `.circleci/config.yaml` | Experimental |
| [Helm](https://helm.sh/) | `helm` | Chart dependencies in `Chart.yaml` and images in values files | Experimental |
| Kubernetes | `kubernetes` | Container image references in manifest YAML | Experimental |
| Kustomize | `kustomize` | Image versions in `kustomization.yaml` or `kustomization.yml` | Experimental |
| Terraform | `terraform` | Provider and module versions in `.tf` files | Experimental |

CircleCI, Compose, Helm, Kubernetes, Kustomize, and Terraform require explicit version objects in `verbose` mode. They do not resolve latest versions or support precise mode. CLI onboarding detects these files and fills in their current versions.

Compose updates direct `services.*.image` tags in block mappings with unquoted keys. Writes preserve comments, quotes, line endings, and unrelated fields. Unsupported service mappings, interpolation, aliases, digests, and multiline quoted scalars produce an error before writing the file. Build-only services are left unchanged.

Execution options such as `update`, `dryRun`, `format`, and `noCache` stay at the root. Use `--target pnpm` or `--target go` to select entries for those managers. For a one-off run, `--language python` selects a language without changing the configuration.

### Docker updates

For Docker, Codependence supports explicit pins, latest tag resolution, and
`mode: "precise"` for Docker Hub and GHCR images.

Tag resolution:

- Selects the highest stable numeric tag that is at least as specific as the current tag and preserves its exact prefix and suffix. For example, `20-slim` remains in the `-slim` family, and `3.19` does not switch to a date tag.
- Resolves repeated images with different tag families independently.
- Resolves `FROM` tags assembled from one Docker `ARG` without changing the composition.
- Leaves digest-pinned images, scratch stages, unresolved variables, and unsupported registries unchanged.
- Fails on mutable tags such as `latest` instead of guessing a version.

For authenticated registry access, set `DOCKERHUB_USERNAME` and
`DOCKERHUB_TOKEN` for Docker Hub, or `GHCR_USERNAME` and `GHCR_TOKEN` for GHCR.
Both GHCR values are required. Docker Hub PATs should be read-only; private
GHCR packages require `read:packages` access.

### GitHub Actions updates

For GitHub Actions, Codependence supports explicit pins, latest release resolution,
and `mode: "precise"`.

- Latest versions resolve to immutable commit SHAs, and existing version comments are refreshed with the release tag.
- Branches and non-version tags resolve to immutable SHAs with the original ref preserved in a comment, such as `owner/action@<sha> # main`. Later runs refresh that SHA from the named ref. Existing notes follow a second `#`, such as `# main # keep this note`.
- A SHA without a tracking comment retains release/tag resolution; Codependence does not guess a default branch. Conflicting tracking refs for the same action and SHA are rejected before updates.
- Local and Docker actions remain unchanged.
- Authenticated lookups use `GITHUB_TOKEN` or `GH_TOKEN` when available.
- For private GHCR packages, the action falls back to its workflow token and retries anonymously when GHCR rejects that token for a public package.

### Helm updates

For Helm, Codependence checks `Chart.yaml` dependency entries and updates explicit
object pins in `mode: "verbose"`. It ignores `appVersion`, local `file://`
dependencies, templates, digest refs, and dependencies without a version.

A pin must identify one source within a target. If `redis` names both a chart
and a container image, Codependence reports both locations before writing any
file in that target. Use separate Helm targets with `files: ["Chart.yaml"]`
and `files: ["values.yaml"]` to pin each independently. If two repositories
supply the same chart name in one file, omit that pin until the name is unambiguous.

### Planned support

| Planned addition | Purpose |
| --- | --- |
| Local repository scans | Report drift across a directory of projects, such as `~/code` |
| Toolchain files | Keep `.nvmrc`, `.node-version`, `.tool-versions`, and `.mise.toml` aligned |
| Other CI YAML | Check service images and runtime versions in pipeline files |

---

> [!NOTE]
>
> ### Codependencies are project dependencies that must stay current or match a specified version.
>
> When a manifest cannot use `latest` directly, Codependence writes the resolved dependency version. Exact versions and supported ranges remain explicit in `.codependencerc`.

---

## Why use Codependence?

**Codependence** is focused on one job: checking and updating dependencies across package managers.

#### Traditional dependency PRs vs. Codependence

Traditional providers optimize for immediate update discovery. Codependence
checks configured package managers in one run.

| Traditional providers                     | Codependence                                 |
| ----------------------------------------- | -------------------------------------------- |
| Open PRs as dependency versions appear    | Runs when the team chooses                   |
| Create a stream of provider-specific work | Uses one configuration across package managers  |
| Leave triage cadence to engineers         | Batches dependency updates for review |

Codependence flow:

```mermaid
flowchart LR
  Managers[Package managers] --> Manifests[Manifests]
  Manifests --> Check[Check drift]
  Check --> Diff[One batched diff]
```

1. Read `.codependencerc` and target manifests.
2. Resolve versions for the selected packages.
3. Fail CI on drift or write one batched update diff.

- It lets teams choose which packages stay current or pinned.
- It can fail CI when dependency versions drift.
- It can update only listed packages, or update everything except listed packages.
- It manages multiple package managers and monorepo scopes from one `.codependencerc`.
- It runs locally, from npm scripts, in GitHub Actions, or in other CI providers.
- It exposes a Node API for custom workflows and internal tooling.

---

### Why _not_ use Codependence?

**Codependence** isn't for everybody or every repository. Here are some reasons why it _might not_ be for you!

- You only need hosted dependency PRs and are happy with Dependabot or Renovate.
- You do not need local or CI enforcement for version drift.
- You prefer manually pinning versions without automated checks.
- You do not need separate dependency settings for different package managers or workspaces.

---

## Demos

In Action!

- **[Codependence Cron](https://github.com/yowainwright/codependence-cron):** Codependence running off a GitHub Action cron job.
- **[Codependence Monorepo](https://github.com/yowainwright/codependence-monorepo):** Codependence monorepo example.

---

## Debugging

### `private packages`

If there is a `.npmrc` file, there is no issue with **Codependence** monitoring private packages. However, if a yarn config is used, Codependence must be instructed to run `version` checks differently.

### Fixes

- With the CLI, add the `--yarnConfig` option.
- With Node.js, add `yarnConfig: true` to your options or your config.
- For other private package issues, submit an [issue](https://github.com/yowainwright/codependence/issues) or [pull request](https://github.com/yowainwright/codependence/pulls).

---

## Development

See the [contributing guide](.github/CONTRIBUTING.md) for the development toolchain and local checks.
See [CLI sandboxes and e2e tests](tests/e2e/README.md) for manual sessions and automated scenarios.

### Release Strategy

Codependence publishes securely to npm with trusted publishing, provenance attestations, and immutable GitHub release assets.
Stable releases also provide standalone Homebrew binaries for macOS and Linux through reviewed tap updates.
[GitHub Releases](https://github.com/yowainwright/codependence/releases) lists release notes and downloadable artifacts.

### 0.3.1 compatibility

The v1 CLI keeps the final pre-1.0 contract from `0.3.1`: the `codependence`
and `cdp` binaries, pre-1.0 CLI flags, flat configuration and embedded `package.json` settings,
and listed-only `codependencies` behavior. An empty list [selects nothing by default](#mode).
The named `script` export retains
the pre-1.0 non-throwing API. Use `checkFiles` or `codependence` when callers
need v1 errors and version-diff results.

---

### Contributing

#### Issues

Report bugs in [GitHub Issues](https://github.com/yowainwright/codependence/issues) with context and reproduction steps.
Report suspected vulnerabilities privately through the [security policy](.github/SECURITY.md).

#### Pull Requests

Follow the [contributing guide](.github/CONTRIBUTING.md#pull-requests) when opening a pull request.

---

## Shoutouts

Thanks to [Dev Wells](https://github.com/devdumpling) and [Steve Cox](https://github.com/stevejcox) for the aligned code leading to this project. Thanks [Navid](https://github.com/NavidK0) for some great insights to improve the API!

---

Made by [@yowainwright](https://github.com/yowainwright), MIT 2022-present
