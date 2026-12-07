# IssueCapsule

**Turn a failing Playwright test into a reviewed, redacted capsule that someone else can
inspect safely and re-run in a no-network container.**

[![CI](https://github.com/velutinous/issuecapsule/actions/workflows/ci.yml/badge.svg)](https://github.com/velutinous/issuecapsule/actions/workflows/ci.yml)
![status: beta](https://img.shields.io/badge/status-beta-orange)
![node: 22+](https://img.shields.io/badge/node-22%2B-339933)
![runtime deps: 0](https://img.shields.io/badge/runtime%20deps-0-blue)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-lightgrey)](LICENSE)

![IssueCapsule viewer: the TinyCart failure, its environment and the verified minimisation](docs/images/viewer-overview.png)

**Demo:** [open the example capsule in the static viewer](https://velutinous.github.io/issuecapsule/demo/) (a read-only export, nothing runs there) and read the [real terminal transcript](docs/demo-transcript.txt) of record, preview, minimise, pack, validate and reproduce. [docs/DEMO.md](docs/DEMO.md) walks through it.

A bug report that says "the total shows NaN" is hard to act on. Sending the Playwright trace
instead hands over request bodies, cookies and auth headers. IssueCapsule sits between the two:

1. **Record** your existing failing test with tracing. IssueCapsule pulls an allow-listed,
   redacted subset out of Playwright's own trace (screenshot, steps, console, page errors, network
   *metadata*), then deletes the trace.
2. **Review** exactly what would be shared: files, sizes, likely secrets, redaction placeholders.
   Nothing is written until you choose.
3. **Pack** an *evidence-only* capsule (no code) or an *executable reproduction* (evidence plus
   the files you selected and the commands to re-run it).
4. The receiver **validates** and **views** it without running anything, and only if they decide
   to, **runs** it in the official Playwright Docker image with no network for the test, no host
   credentials and resource limits. The verdict says whether the *same* failure happened.
5. Optionally **minimise**: IssueCapsule drops files the failure does not need, re-running it in
   Docker after each change, and only says "verified minimal" when that has been checked.

Everything stays on your machine. IssueCapsule never uploads anything.

> **Beta.** The CLI and capsule format may change before 1.0. Automated redaction is imperfect;
> review a capsule before you share it. See [limitations](#limitations).

## Install

Requires Node.js 22 or newer. Docker is needed only for `run` and `minimise`.

```sh
# From the v0.1.0-beta.1 release (not on npm yet)
npm install -g https://github.com/velutinous/issuecapsule/releases/download/v0.1.0-beta.1/issuecapsule-0.1.0-beta.1.tgz
issuecapsule doctor
```

Or from source: `git clone https://github.com/velutinous/issuecapsule && cd issuecapsule && npm link`
(there are no dependencies to install). Check a download against `SHA256SUMS.txt` on the release
page: `sha256sum -c SHA256SUMS.txt --ignore-missing`.

## Quick start

In a Node.js project that already has `@playwright/test` and a test that shows the bug:

```sh
issuecapsule init --project . --spec tests/checkout.spec.ts
# edit issuecapsule.config.json: title, steps, expected/actual, files.include
issuecapsule record  --project .        # runs the test with --trace on, extracts redacted evidence
issuecapsule review  --project .        # opens the review UI on 127.0.0.1 (or: issuecapsule preview)
issuecapsule pack    --project .        # executable capsule; add --kind evidence for evidence only
```

Receiving a capsule:

```sh
issuecapsule validate bug.capsule.tgz   # structure, paths, sizes, hashes, commands
issuecapsule view     bug.capsule.tgz   # read-only viewer in your browser
issuecapsule inspect  bug.capsule.tgz   # manifest + exact run plan in the terminal
issuecapsule run      bug.capsule.tgz   # asks you to type "run", then reproduces in Docker
```

`run` exits 0 when the failure reproduced, 3 when the test passed, 4 for a different failure and
5 when the run could not decide.

## Try the demo

[`examples/tinycart`](examples/tinycart) is a small synthetic shop with a real bug: the `SAVE10`
coupon turns the total into `£NaN`. It also has deliberate noise (an unrelated 503, a fake token
in `.env`, a fake bearer token and a test card number in requests) so you can see what gets
withheld.

```sh
git clone https://github.com/velutinous/issuecapsule && cd issuecapsule
npm run demo:setup
scripts/demo.sh            # record → preview → minimise → pack → validate → inspect → run
```

The walkthrough with real output is in [docs/DEMO.md](docs/DEMO.md). Ready-made capsules are in
[`examples/capsules`](examples/capsules), and a static, read-only rendering of one is on
[GitHub Pages](https://velutinous.github.io/issuecapsule/demo/) (a page, not a service: nothing
runs there).

## Screenshots

| Review before sharing | Capsule viewer |
|---|---|
| ![Review UI: what to share, sensitive findings, redaction placeholders](docs/images/review-share.png) | ![Viewer: reproduction plan and the clean-container verdict](docs/images/viewer-reproduce.png) |
| ![Viewer: final screenshot and test steps](docs/images/viewer-evidence.png) | ![Viewer: network metadata with header names only](docs/images/viewer-network.png) |

## What a capsule contains

| | Evidence-only | Executable |
|---|---|---|
| Report: title, steps, expected, actual | ✓ | ✓ |
| Failure: test, error, signature | ✓ | ✓ |
| Environment: OS, Node, npm, Playwright, real browser version, lockfile hashes, direct dependencies, git commit and dirty state | ✓ | ✓ |
| Final screenshot, steps, console, page errors, network metadata (redacted) | ✓ | ✓ |
| Selected project files | – | ✓ |
| Install and test commands, pinned Playwright image | – | ✓ |
| Minimisation result (if verified for these files) | – | ✓ |

Never captured: request or response bodies, cookie and auth header values, browser profiles or
storage state, `.env` files, keys, `node_modules`, the raw trace, hostnames or usernames.
Format details: [docs/CAPSULE-FORMAT.md](docs/CAPSULE-FORMAT.md).

## How the safety works

- **Explicit selection.** Only files matched by `files.include` are considered. A fixed deny list
  (env files, keys, credentials, browser state, dependencies, caches, archives, databases) applies
  whatever the config says, and symlinks are never followed.
- **Redaction with stable placeholders.** Values from `.env` files and secret-looking environment
  variables, plus detectors for common token formats, emails and card numbers, become
  `[REDACTED:kind#n]`; the same value always gets the same placeholder.
- **A gate before packing.** Likely secrets in selected source files block `pack` until you remove
  the file, accept the finding, or redact the shipped copies.
- **A strict reader.** Imported archives may contain only regular files with safe relative paths;
  size, count and decompression limits apply; every file must match the manifest's SHA-256.
- **No automatic execution.** `run` prints the plan and waits for you. The container gets only the
  project files, drops all capabilities, runs unprivileged with memory/CPU/process/time limits,
  and has no network while the test runs.

Full threat model and its limits: [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).

## Configuration

`issuecapsule.config.json` (JSON Schema: [schema/config.schema.json](schema/config.schema.json)):

```json
{
  "title": "SAVE10 coupon makes the cart total NaN",
  "steps": ["Open the cart", "Type save10 into Coupon", "Press Apply"],
  "expected": "Total drops to £45.00",
  "actual": "Total shows £NaN",
  "test": { "command": ["npx", "playwright", "test"], "spec": "tests/coupon.spec.js", "project": "chromium", "timeoutMs": 180000, "passEnv": [] },
  "files": { "include": ["package.json", "package-lock.json", "playwright.config.js", "server.js", "public/**", "tests/coupon.spec.js"], "exclude": [] },
  "evidence": { "screenshots": true, "console": true, "network": true, "maskFillValues": false, "headerValues": ["content-type"] },
  "redact": { "env": ["MY_API_TOKEN"], "literals": [] }
}
```

`test.command` is an argv array (no shell). `passEnv` names variables your app needs locally;
their values are used for the run and redacted, never recorded.

## Commands

| Command | What it does |
|---|---|
| `init --project <dir> [--spec <file>]` | Write a starter config with an explicit file list |
| `record --project <dir> [--keep-raw]` | Run the test with tracing; extract redacted evidence into `.issuecapsule/` |
| `preview --project <dir> [--kind] [--json]` | Show included and excluded files, size, findings, placeholders |
| `review --project <dir>` | Local review UI: edit the report and selection, acknowledge findings, pack |
| `minimise --project <dir> [--max-runs] [--time-budget-min]` | Bounded file-removal search with Docker re-runs |
| `pack --project <dir> [--kind evidence\|executable] [--accept <id>] [--redact-files]` | Write the capsule |
| `validate <capsule> [--json]` | Check without executing |
| `inspect <capsule>` | Print manifest and run plan |
| `view <capsule>` | Local read-only viewer |
| `export-html <capsule> --out <dir>` | Static viewer page |
| `run <capsule> [--yes] [--out] [--ca-cert] [--timeout-min] [--memory] [--cpus]` | Reproduce in Docker |
| `doctor` | Check Node and Docker |

`--ca-cert <pem>` mounts a CA certificate for the install phase only, for networks that
intercept TLS.

## Tests

68 automated tests (`node --test`): redaction, file selection, the tar reader against hostile
archives (traversal, links, devices, duplicates, decompression bombs), validation of tampered
capsules, trace extraction from a synthetic trace, the local server's token/Host/Origin/CSP
checks, the CLI, and end-to-end runs against the TinyCart app with real Playwright. With
`ISSUECAPSULE_DOCKER_TESTS=1` the end-to-end tests also reproduce the capsule in Docker, check
that a **fixed** copy is reported as `not reproduced`, and run minimisation.

CI runs the suite on Ubuntu (Node 22 and 24) and macOS (Node 22), the Docker tests on Ubuntu, and
a two-job demo: one runner records and packs the capsule, a second runner with only the capsule
and the packaged CLI reproduces it.

## Limitations

- Node.js projects with `@playwright/test` and npm lockfiles only (`package-lock.json` or
  `npm-shrinkwrap.json`). Executable capsules need npm; recording pnpm, Yarn or Bun projects is
  untested.
- Reproduction runs on Linux containers. Recording is tested on Linux and macOS; Windows is
  untested.
- The container uses the Node.js version that ships in the Playwright image, which may differ from
  the recorded one; the result lists such differences.
- Evidence extraction reads Playwright's internal trace format (tested with 1.63). A future
  Playwright release may need an update.
- Redaction is pattern- and value-based and will miss some secrets. Screenshots are not redacted.
- Running a capsule runs its code inside a container, not a VM, and `npm ci` has network access.
- Capsules are not signed.
- Minimisation removes whole files only, and treats `package.json`, the lockfile, the Playwright
  config and the test file as fixed.

## Roadmap

Focused next steps, in rough order: pnpm and Yarn lockfiles for executable capsules; capsule
signing; optional screenshot masking via Playwright's `mask` locators; an `evidence diff` between
the original and reproduction runs in the viewer; Windows recording support.

## Documentation

[Architecture](docs/ARCHITECTURE.md) · [Security model](docs/SECURITY-MODEL.md) ·
[Capsule format](docs/CAPSULE-FORMAT.md) · [Demo walkthrough](docs/DEMO.md) ·
[Research and alternatives](docs/RESEARCH.md) · [Changelog](CHANGELOG.md) ·
[Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Notices](NOTICE.md)

## Licence

MIT. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
