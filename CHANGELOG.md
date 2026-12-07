# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). Pre-1.0 releases may change the CLI and the
capsule format; the format carries its own version (`issuecapsule/1`).

## [0.1.0-beta.1] - 2026-12-07

First public beta.

### Added
- `init`, `record`, `preview`, `review`, `pack` for creating capsules from an explicit project
  directory and a configured Playwright test.
- Evidence extracted from Playwright's own trace: final screenshot, test steps, console messages,
  page errors and network metadata (method, redacted URL, status, sizes, timing, header names).
  The raw trace is deleted after extraction and never packed.
- Redaction pipeline with stable placeholders (`[REDACTED:kind#n]`), pattern detectors, values
  from `.env` files and secret-looking environment variables, and `<PROJECT>`/`<HOME>` path markers.
- Explicit file selection with a fixed deny list (env files, credentials, keys, browser state,
  dependencies, caches, archives, databases) and a sensitive-content scan of selected files.
- Two capsule kinds: evidence-only and executable reproduction.
- Deterministic `.capsule.tgz` format with a SHA-256 manifest; strict, bounded reader.
- `validate`, `inspect`, `view` (local read-only viewer) and `export-html` (static viewer).
- `run`: confirmation-gated reproduction in the official Playwright Docker image, with an
  install phase and a no-network, read-only test phase; verdicts `reproduced`,
  `not-reproduced`, `different-failure`, `inconclusive`, `error`.
- `minimise`: bounded, user-started file-removal search that re-runs the reproduction in Docker
  and claims "verified 1-minimal" only after a full pass removes nothing.
- Local review UI (token-protected, 127.0.0.1 only, strict CSP).
- TinyCart synthetic demo and example capsules.
