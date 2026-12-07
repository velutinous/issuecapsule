# Capsule format `issuecapsule/1`

A capsule is a gzip-compressed POSIX ustar archive, conventionally named `*.capsule.tgz`.
Every entry is under `capsule/`. Archives are deterministic: entries are sorted, mtimes are 0,
modes are 0644/0755, owners are 0.

```
capsule/
  capsule.json            manifest (below)
  REPRODUCE.md            human-readable summary and instructions
  evidence/
    console.json          [{type, text, location:{url,line,column}, timeMs}]
    page-errors.json      [{message, stack, timeMs}]
    network.json          [{method, url, status, statusText, mimeType, responseBytes, requestBodyBytes,
                            durationMs, failed, failureText, requestHeaders:[{name, value|null}],
                            responseHeaders:[…], startedAt}]
    steps.json            [{title, category, durationMs, error}]
    screenshot.jpg        last screencast frame (optional)
    test-output.txt       last 200 lines of test output, redacted
  project/                executable capsules only: the selected project files
```

No other paths are valid. Every file except `capsule.json` is listed in `capsule.json → files`
with its size and SHA-256.

## `capsule.json`

| Field | Meaning |
|---|---|
| `format` | `"issuecapsule/1"` |
| `kind` | `"evidence"` (no project files, no commands) or `"executable"` |
| `createdAt`, `tool` | creation time; `{name, version}` |
| `report` | `{title, steps[], expected, actual}` written by the sender |
| `outcome` | `{status, primary, tests[], errors[], recordedAt, durationMs}`; `primary` = first failing test with `title`, `project`, `status`, normalised `error`, `signature` |
| `environment` | `os`, `runtime` (node, npm), `packageManager`, `playwright`, `browser` (name, real version), `packageJson` hash, `lockfiles[]` (name, sha256), `dependencies[]` (name, range, resolved), `git` (commit, branch, dirty, dirtyIncluded[], dirtyOtherCount) |
| `browserContext` | browser name, viewport, locale, base URL from the trace |
| `evidence` | `{files[], counts}` |
| `recordedCommand` | argv used during recording (output path replaced by `<OUTPUT>`) |
| `reproduce` | executable only: `{runner:"docker", image, workdir:"project", install, test, expect:{title, project, status, signature}}` |
| `redaction` | `{rulesVersion, placeholders[{placeholder, kind, occurrences}], redactedSourceFiles[], note}` |
| `review` | `{excluded[{path, reason}], acknowledgedFindings[], openFindings[]}` |
| `minimisation` | `null` or `{status, summary, runs, removed[], kept[], protected[], image, attempts[], verifiedAt}`; included only if the minimised selection still matches the packed files |
| `files` | `[{path, size, sha256}]` |

## Rules enforced by `validate`

- `reproduce.install` is exactly `["npm","ci","--ignore-scripts","--no-audit","--no-fund"]`.
- `reproduce.test` starts with `npx playwright test`; flags are limited to `--project`,
  `--grep`, `--grep-invert`, `--trace`, `--reporter`, `--retries`, `--workers`, `--timeout`,
  `--config`, `--repeat-each`, `--max-failures`; paths are relative and stay in the project.
- `reproduce.image` matches `mcr.microsoft.com/playwright:vX.Y.Z-(noble|jammy)` and `X.Y.Z`
  equals `environment.playwright.test`.
- Executable capsules include `project/package.json` and `project/package-lock.json` (or
  `npm-shrinkwrap.json`), and no deny-listed path or `node_modules`.

## Failure signature

`sha256(testTitle + "\n" + normalisedError)` truncated to 16 hex characters. Normalisation
strips ANSI colours, `Timeout:` lines, call logs and stack lines, durations, absolute paths and
line:column numbers, and keeps at most six lines.

## Placeholders

`[REDACTED:<kind>#<n>]`: the same value gets the same placeholder across every evidence file in
a capsule. `<PROJECT>` and `<HOME>` replace local paths.

A JSON Schema for the config file is in [`schema/config.schema.json`](../schema/config.schema.json).
