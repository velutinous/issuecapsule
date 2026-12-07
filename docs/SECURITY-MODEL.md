# Security model

IssueCapsule moves failure data between people. Two things can go wrong: the sender leaks
something private, or the receiver runs something hostile. This document says what IssueCapsule
does about each, and what it does not do.

## Assets

- Sender: credentials (tokens, cookies, keys), personal data in the app or test data, unrelated
  source and files, details of their machine (username, paths, hostname).
- Receiver: their machine, credentials and network.

## Sender side: what is captured

| Data | Default | Notes |
|---|---|---|
| Project files | only files matched by `files.include` | fixed deny list always applies (below); symlinks are never followed |
| Raw Playwright trace | **never packed**; deleted after extraction | `--keep-raw` keeps it locally |
| Network | method, URL (sensitive query values redacted), status, sizes, timing, header **names** | header values only for an allow-list (`content-type`, `content-length`, `cache-control`); request and response **bodies are never captured** |
| Cookies, storage state, browser profile | never | deny list blocks `storageState*.json`, `.auth/`, `Cookies`, profile directories |
| Console messages, page errors, test steps | yes, redacted | typed text appears in "Fill" step titles; set `evidence.maskFillValues` to hide it |
| Screenshot | last screencast frame | **not redacted**; the preview warns about it |
| Environment | OS platform/release/arch, Node, npm, Playwright, browser version, lockfile hashes, direct deps, git commit/branch/dirty paths of included files | no hostname, username, remotes or environment values |

**Deny list** (cannot be overridden): `node_modules`, `.git`, build output and caches,
`.env*` (except `.env.example/.sample/.template`), `.npmrc`, `.yarnrc*`, `.netrc`, `.pgpass`,
`.git-credentials`, `.ssh`, `.aws`, `.gnupg`, `.docker`, `.kube`, `.azure`, gcloud config,
`*.pem/key/p12/pfx/jks/keystore/kdbx/crt`, SSH keys, `credentials*`, `secrets*`, saved browser
login state, browser profile files, `*.har/trace/zip/tgz/tar/gz/7z/rar`, `*.sqlite/db`.

**Redaction.** Every captured string goes through the redactor:

1. Literal values from the project's `.env*` files, from environment variables whose names look
   secret (`TOKEN`, `SECRET`, `PASSWORD`, `API_KEY`, `DATABASE_URL`, …), and from
   `redact.env` / `redact.literals` in the config.
2. Pattern detectors: private keys, AWS keys, GitHub, Anthropic, OpenAI, Stripe, Slack, Google
   and npm tokens, JWTs, bearer tokens, credentials in URLs, `name = value` secret assignments,
   email addresses, Luhn-valid card numbers.
3. Project and home paths become `<PROJECT>` and `<HOME>`.

Each distinct value gets a stable placeholder such as `[REDACTED:jwt#2]`, so a reviewer can see
that the token in the console and the token in a URL are the same one without seeing it.

**Selected source files** are scanned with the same detectors. `pack` refuses while a
high-severity finding is unresolved. The sender can remove the file, accept a specific finding
(`--accept <id>`, or a checkbox in the review UI) or pass `--redact-files`, which rewrites the
values in the shipped copies. Rewriting source can change behaviour, which is why the review UI
says to reproduce afterwards.

**Automated redaction is imperfect.** It misses secrets in formats it does not know, secrets
split across strings, encoded values, personal data that is not an email address or card
number, and anything in the screenshot. The preview and review UI say this; review the capsule
before sharing it.

**Nothing leaves the machine.** IssueCapsule never uploads anything. Capsules are written to
`<project>/.issuecapsule/out/` (which gets a `.gitignore`) or to `--out`.

## Receiver side: importing and running

**Validation (no execution).** `validate`, `inspect` and `view` read the archive with a strict
reader that:

- accepts only gzip-compressed ustar with regular files and directories; symlinks, hard links,
  devices, FIFOs, pax and GNU extension headers are rejected;
- rejects absolute paths, drive letters, backslashes, `.`/`..`/empty segments, control
  characters, paths over 240 characters or 24 levels, and duplicate or case-colliding paths;
- bounds the archive (100 MB), total expanded size (200 MB, enforced during decompression so a
  gzip bomb fails early), per-file size (50 MB) and file count (5,000);
- verifies tar header checksums and truncation.

Then the validator checks the manifest schema, that every listed file exists with the right
size and SHA-256, that there are no unlisted files, kind rules (evidence-only capsules have no
project files and no commands), the deny list again, the image (official
`mcr.microsoft.com/playwright:vX.Y.Z-noble|jammy`, matching the recorded Playwright version),
the exact install command, and the test command (`npx playwright test` plus allow-listed flags,
relative paths only). It re-scans shipped text for secrets and warns about `package.json`
lifecycle scripts.

**The viewer** binds to `127.0.0.1`, requires a random 192-bit token in every URL, checks the
`Host` header (DNS-rebinding defence) and `Origin`, accepts only JSON for writes (and has no
write endpoints in view mode), sends a strict CSP (`script-src 'self'`, no inline script) and
inserts capsule text with `textContent`. The static export embeds capsule data as escaped JSON.

**Running** (`issuecapsule run`) never happens automatically. The CLI prints the manifest,
validation result and exact plan, then requires typing `run` (or `--yes`). It refuses invalid
or evidence-only capsules. The container:

- gets only the capsule's project files (no home directory, SSH keys, cloud credentials, Docker
  socket or host environment variables);
- runs as an unprivileged UID with all capabilities dropped and `no-new-privileges`;
- is limited in memory (2 GB), CPUs (2), processes (512), `/tmp` (1 GB) and time (10 min per
  phase), and is killed on timeout or Ctrl+C;
- install phase: default bridge network, `npm ci --ignore-scripts`;
- test phase: `--network none`, read-only root filesystem.

## Limits of the model

- **Code in the capsule runs in the container.** Tests and the Playwright `webServer` command
  are code. The container limits what that code can reach; it is not a VM. A container escape
  in Docker or the kernel would defeat it. For high-risk capsules, run on a disposable VM.
- **The install phase has network access** so that `npm ci` can reach the registry. Lifecycle
  scripts are disabled, but a malicious package already in the lockfile could still be
  downloaded. The test phase has no network.
- **Chromium's own sandbox is off** in the container (Playwright disables it when not using a
  seccomp profile; see the [Playwright Docker docs](https://playwright.dev/docs/docker)). The
  pages loaded are the capsule's own local app.
- Validation proves integrity relative to the manifest, not authenticity: anyone can build a
  valid capsule. There is no signing in this beta.
- The trace extractor parses Playwright's internal format; malformed traces are bounded but
  could produce incomplete evidence.

Report vulnerabilities as described in [SECURITY.md](../SECURITY.md).
