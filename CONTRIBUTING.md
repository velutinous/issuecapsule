# Contributing

Thanks for helping. IssueCapsule is a small, dependency-free Node.js tool; please keep it that way
unless a dependency clearly pays for itself.

## Setup

```sh
git clone https://github.com/velutinous/issuecapsule.git
cd issuecapsule
npm run demo:setup        # installs the TinyCart demo and a Chromium for Playwright
npm run lint
npm test                  # unit + end-to-end (no Docker)
npm run test:docker       # also runs capsules in Docker and minimisation (needs Docker)
```

Node 22 or newer. There is nothing to `npm install` at the root.

## Guidelines

- Every behaviour change needs a test. Security-relevant changes (capture, redaction, file
  selection, archive reading, validation, the runner, the local server) need a test that shows
  the protection holds, and an update to `docs/SECURITY-MODEL.md`.
- Never widen what is captured by default.
- Capsule format changes must keep `validate` strict and update `docs/CAPSULE-FORMAT.md`.
  Breaking changes need a new format version.
- Use argv arrays, never a shell, for child processes.
- Insert untrusted text into the UI with `textContent`.
- Keep messages plain and specific; say what happens next.
- Add user-visible changes to `CHANGELOG.md` under "Unreleased".

## Screenshots and demo

`node scripts/screenshots.mjs <capsule>` and `node scripts/record-demo.mjs` regenerate the README
images from the real UI. `scripts/demo.sh` regenerates the example capsules and transcript.
