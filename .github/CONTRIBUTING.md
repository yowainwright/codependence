# Contributing

## Setup

Install [mise][mise-install] and [activate it in your shell][mise-shell]. From
the repository root, install the Node.js, Nub, and lint tools pinned in
[`.mise.toml`](../.mise.toml), then install project dependencies.

```sh
mise install
nub install
```

For a global npm installation of [Nub][nub-install], use the official scoped package.

```sh
npm install --global @nubjs/nub@0.11.3
```

## Local Checks

Before opening a pull request, run:

```sh
nub run build
nub run lint
nub run test
```

Use `nub run coverage` for changes that affect dependency parsing, update
logic, or CLI behavior.
For Bundler provider changes, also run `nub run test:ruby`. CI runs the native
Ruby suite in a separate job.

Turbo runs builds, lint, tests, coverage, and docs. `nub run validate` builds
the CLI before testing and runs lint; add `--force` to bypass caching.
`nub run docs:test:smoke` builds and tests the docs separately.
Target one test file with `nub run test -- tests/unit/scripts/release/index.test.ts`.

Install the pnpm version pinned in `package.json` if missing; CI installs it.
`nub exec --node` prevents Nub/pnpm runtime conflicts. Use `nub install` for
dependencies; tasks warn about drift without reinstalling.

Publishing forces validation and a CLI build before packing. Native builds
and shell checks are uncached; release creation and publication stay outside Turbo.

## Pull Requests

- Open a pull request against `main` using the [pull request template](PULL_REQUEST_TEMPLATE.md).
- Keep changes focused on one issue or feature.
- Add or update tests for behavior changes.
- Update README or docs when command flags, config fields, or public APIs
  change.
- Describe the problem, the approach, and the local checks you ran.
- Request an approving review from someone other than the author before merging.

[mise-install]: https://mise.jdx.dev/installing-mise.html
[mise-shell]: https://mise.jdx.dev/shell-setup.html
[nub-install]: https://nubjs.com/docs/install
