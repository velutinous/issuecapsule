# Architecture

IssueCapsule is a Node.js (22+) command-line tool with no runtime dependencies. It has two
sides: the **sender** records and packs a failure from their own project; the **receiver**
validates, inspects and, only if they choose, reproduces it in a container.

```
 sender's project                                    capsule (.capsule.tgz)                 receiver
 ───────────────                                     ──────────────────────                 ────────
 issuecapsule.config.json ─┐
 npx playwright test       │ record                  capsule/capsule.json  (manifest,       validate ─ strict tar reader,
   --trace on ─────────────┼──► trace.zip ──extract──►        sha256 per file)                         hashes, paths, commands
   --reporter json         │   (raw, local only,     capsule/evidence/*    (redacted)        inspect / view ─ read only
                           │    deleted afterwards)  capsule/project/*     (executable only) run ─ Docker, after "run" typed
 explicit file selection ──┴─ preview / review ──► pack  capsule/REPRODUCE.md                minimise (sender side, Docker)
```

## Modules (`src/`)

| Module | Responsibility |
|---|---|
| `config.js` | Loads and validates `issuecapsule.config.json`; every problem is reported at once. Requires an explicit project directory. |
| `record.js` | Runs the configured test as an argv array (no shell) with `--trace on --reporter json,line --retries 0 --workers 1 --output <run>/raw`, a scrubbed environment, a timeout and SIGINT cancellation (the whole process group is killed). Builds the run directory. |
| `zip.js`, `trace.js` | Bounded ZIP reader for Playwright traces; allow-list extraction of console messages, page errors, network metadata, test steps and the last screencast frame. Everything passes the redactor. |
| `redact.js` | Detectors, literal-value matching (`.env` files, secret-looking environment variables, configured names and literals) and stable placeholders. |
| `select.js` | Glob-based explicit selection, fixed deny list, symlink refusal, size limits, sensitive-content scan. |
| `manifest.js` | Environment manifest: OS, Node/npm, Playwright and real browser version (launched with a timeout), lockfile and `package.json` hashes, direct dependencies with resolved versions, git commit/branch/dirty state. |
| `outcome.js` | Summarises the Playwright JSON report; normalises errors (no colours, timings, paths or call logs) and hashes them into a failure signature; compares runs. |
| `pack.js`, `tar.js`, `format.js` | Export preview, finding gate, optional source redaction, deterministic tar.gz writer, `REPRODUCE.md`, format constants. |
| `validate.js` | Import boundary: strict reader, schema, per-file hashes, no unlisted files, kind rules, image/command allow-lists, deny list re-check, secret re-scan, lifecycle-script warning. |
| `run.js` | Docker runner with an explicit plan, two phases, limits, timeouts, cancellation, image digest capture and verdict. |
| `minimise.js` | Bounded file-removal search over Docker runs, with honest status. |
| `server.js`, `ui/` | Local review UI and viewer; static export. |
| `cli.js` | Commands, confirmation prompts, exit codes. |

## Key decisions

**Read Playwright's own trace instead of instrumenting the test.** An earlier design used a
custom fixture that the test would import. That requires editing the test and shipping
IssueCapsule into the reproduction environment. Playwright already records console messages,
network metadata, screencast frames and test steps when `--trace on` is passed on the command
line, so IssueCapsule needs no code change in the project. The cost: the trace format is
internal to Playwright and versioned (version 9 in 1.63). The extractor is tolerant (unknown
events are ignored) and the end-to-end test runs against a real trace, so a format change shows
up as a failing test rather than silently missing evidence.

**Never ship the trace.** A trace contains request and response headers and bodies, cookies and
DOM snapshots ([Playwright trace viewer docs](https://playwright.dev/docs/trace-viewer)). It is
extracted locally and then deleted (`--keep-raw` keeps it, and the CLI says that it holds
unredacted data).

**Argv, not shell strings.** Test commands are arrays. There is no shell anywhere in the
record or run paths.

**Docker as the isolation boundary.** Executing someone else's test means executing their
code (test files, `webServer` commands). Validation and command allow-lists are defence in
depth; the container is the boundary. See [SECURITY-MODEL.md](SECURITY-MODEL.md).

**Official, version-pinned images.** The image is derived from the recorded
`@playwright/test` version (`mcr.microsoft.com/playwright:vX.Y.Z-noble`), because Playwright
cannot find its browsers when the package and image versions differ
([Playwright Docker docs](https://playwright.dev/docs/docker)). The resolved image digest is
written to the reproduction result.

**Two-phase run.** `npm ci` needs the registry, the test does not. The install phase has
network and runs `npm ci --ignore-scripts`; the test phase has `--network none` and a
read-only root filesystem. The Playwright `webServer` starts inside the container on loopback.

**`--shm-size` instead of `--ipc=host`.** Playwright recommends `--ipc=host` for Chromium.
Sharing the host IPC namespace weakens isolation, so IssueCapsule gives the container a 1 GB
`/dev/shm` instead. `--init` is used as recommended.

**Failure signatures.** A reproduction counts only when the same test fails with the same
normalised error. "It failed somehow" is reported as `different-failure`.

**Deterministic archives.** Sorted entries, zero mtimes and fixed modes, so the same inputs
produce the same bytes and hashes are meaningful.

**No runtime dependencies.** The tar writer/reader, ZIP reader, glob matcher and UI are small
and written for this purpose, which keeps the import boundary auditable and installation
trivial.
