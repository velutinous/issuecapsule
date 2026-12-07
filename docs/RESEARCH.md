# Research notes (December 2026)

## The problem

Browser bugs travel badly. A failing Playwright test on one machine arrives elsewhere as a
paragraph, a screenshot and "works for me". The artefacts that do carry the detail are risky to
share:

- **Playwright traces** contain actions, DOM snapshots, console output and network requests
  *with headers and bodies* ([trace viewer docs](https://playwright.dev/docs/trace-viewer)).
  A 2026 vendor write-up on leaks from Playwright artefacts lists authorization headers,
  bearer tokens and `Set-Cookie` values stored in trace archives, plus HAR files,
  `storageState.json`, screenshots and attached logs
  ([Currents, "Playwright: avoid data leaks"](https://currents.dev/posts/playwright-avoid-data-leak)).
  Its mitigations are configuration changes in the test suite, not a sharing workflow.
- Playwright's MCP server and CLI added secret redaction for console output in mid-2026, but
  that covers tool output, not traces, HARs or storage state
  ([Bug0 summary](https://bug0.com/blog/playwright-mcp-cli-secret-redaction-2026); third-party
  source, not verified against Microsoft's changelog).
- Running a stranger's reproduction means running their code. Playwright's own Docker image
  "is not recommended" for untrusted websites and runs as root by default, which disables the
  Chromium sandbox ([Playwright Docker docs](https://playwright.dev/docs/docker)).

## Alternatives and how IssueCapsule differs

| Tool | What it does well | Gap IssueCapsule targets |
|---|---|---|
| Playwright trace viewer / `show-trace` | Complete, time-travel debugging of a run | The trace is all-or-nothing: bodies, cookies and headers included; no review step, no environment manifest, no way to re-run the failure |
| Bug-capture browser extensions (e.g. [Jam](https://jam.dev)) | One-click screen recording with console and network for manual QA | Hosted service; captures manual sessions, not a test; no executable reproduction |
| Session replay / time-travel debuggers | Rich recordings | Hosted, broad capture; not a minimal, reviewable, re-runnable artefact |
| `envinfo`-style issue templates | Environment text in issues | No evidence, no files, no reproduction |
| "Make a minimal repro repo" (manual) | Gold standard | Slow; leaks are easy; no evidence that it still fails |

**Specific advantage:** IssueCapsule turns the failing test the developer already has into a
local, reviewed artefact that (1) carries only an allow-listed, redacted subset of the trace,
(2) shows exactly what will be shared before anything is written, (3) can be validated without
running, (4) can be re-run on another machine in a no-network container with a verdict tied to
the original failure signature, and (5) can be minimised with a verified, honestly labelled
result. Nothing is uploaded anywhere.

## Name check

- npm: `issuecapsule` returned 404 (unregistered) on 2026-12-07.
- GitHub/web search for "IssueCapsule" and "issue-capsule" found no project with that name
  (only unrelated "capsule" projects).

## Primary sources used for implementation

- Playwright Docker images, tags and recommendations: https://playwright.dev/docs/docker
- Playwright trace contents: https://playwright.dev/docs/trace-viewer
- Playwright CLI flags (`--trace`, `--reporter`, `--output`, `--project`): https://playwright.dev/docs/test-cli
- JSON reporter and `PLAYWRIGHT_JSON_OUTPUT_FILE`: https://playwright.dev/docs/test-reporters#json-reporter
- Docker run options (`--network none`, `--read-only`, `--cap-drop`, `--security-opt no-new-privileges`, `--pids-limit`): https://docs.docker.com/reference/cli/docker/container/run/
- npm ci and `--ignore-scripts`: https://docs.npmjs.com/cli/commands/npm-ci
- Node.js release schedule (22 maintenance LTS, 24 active LTS): https://nodejs.org/en/about/previous-releases

The trace's internal structure (JSON-lines files `*.trace`, `*.network`, `test.trace`,
`screencast/*.jpeg`) was confirmed by inspecting traces from Playwright 1.63.0; it is not a
documented public format.
