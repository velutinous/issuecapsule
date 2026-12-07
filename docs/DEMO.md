# Demo: a synthetic browser bug, from failing test to clean reproduction

Everything below is real output from `scripts/demo.sh`, run on 2026-12-07 (Linux, Node 22,
Playwright 1.63.0, Docker 29). The full, unedited transcript is in
[demo-transcript.txt](demo-transcript.txt); long Playwright output is shortened here with `…`.
`--ca-cert` appears because that machine's network intercepts TLS; you will not normally need it.

## The bug

[`examples/tinycart`](../examples/tinycart) is a tiny shop. Applying `SAVE10` should take 10% off
£50.00, but `/api/coupons` returns the discount as the string `"10%"` and the page computes
`subtotal * (1 - "10%" / 100)`, which is `NaN`. The Playwright test
[`tests/coupon.spec.js`](../examples/tinycart/tests/coupon.spec.js) fails on it.

The app also carries deliberate noise: a fake API token in `.env`, a bearer token and session
cookie on API requests, a test card number in the coupon request body, an unrelated 503, and
files the bug does not need.

## 1. Record

```
$ issuecapsule record --project .
…  (Playwright output)
✗ failed  SAVE10 coupon takes 10% off the cart total
Error: expect(locator).toHaveText(expected) failed
Locator:  getByTestId('total')
Expected: "£45.00"
Received: "£NaN"
Evidence: 2 console error(s), 0 page error(s), 1/7 failed request(s), 6 step(s), final screenshot
Redacted 1 distinct value(s). Raw trace deleted.
Saved run 2026-12-07T02-28-38-594Z → .issuecapsule/runs/2026-12-07T02-28-38-594Z
Next: issuecapsule review --project .   (or: preview / pack)
```

The fake token from `.env` appeared in a console message; it is now `[REDACTED:env-file-value#1]`
in the evidence. The raw trace (which held the card number, cookie and bearer token) is gone.

## 2. Preview what would be shared

```
$ issuecapsule preview --project .
Export preview (executable capsule, about 44 KB) for run 2026-12-07T02-28-38-594Z [failed]
Included project files
    package-lock.json 1.7 KB
    package.json 324 B
    playwright.config.js 376 B
  ! public/app.js 1.6 KB
  ! public/help.html 218 B
    public/index.html 618 B
    public/style.css 284 B
    README.md 906 B
  ! server.js 2.5 KB
    tests/coupon.spec.js 482 B
Evidence
    evidence/console.json 743 B
    evidence/page-errors.json 3 B
    evidence/network.json 12 KB
    evidence/steps.json 791 B
    evidence/screenshot.jpg 12 KB
    evidence/test-output.txt 2.1 KB
Excluded
    .env — environment file (may hold secrets) (always)
Possible sensitive content
  medium public/app.js:19:card-number
           const res = await fetch('/api/coupons', { method: 'POST', headers, body: JSON.stringify({ code, card: '424…••••••' }) });
  medium public/help.html:2:email
         <body><h1>Help</h1><p>Coupons: SAVE10 (10% off), WELCOME5 (£5 off). Questions: sup…••••••</p></body></html>
  high   server.js:12:env-file-value
         const demoToken = process.env.TINYCART_API_TOKEN || 'tc_…••••••';
  medium server.js:24:email
             return res.end(JSON.stringify({ token: demoToken, user: 'dem…••••••' }));
Redaction placeholders in evidence
  [REDACTED:env-file-value#1] ×1
• The screenshot is not redacted automatically. Check it for on-screen personal data before sharing.
• Automated redaction is imperfect. Review every file before you share the capsule.
```

`.env` was listed in `files.include` on purpose: the deny list refuses it anyway.

## 3. Minimise (optional, Docker)

```
$ issuecapsule minimise --project . --yes
Minimise: up to 30 Docker runs or 30 min, whichever comes first. Protected: package.json, lockfile, Playwright config, the test spec.
  run  1  baseline → reproduced 6s
  run  2  without public/app.js, public/help.html, public/index.html, public/style.css → different-failure 8s
  run  3  without README.md, server.js → error 2s
  run  4  without public/app.js → different-failure 8s
  run  5  without public/help.html → reproduced 5s
  run  6  without public/index.html → different-failure 8s
  run  7  without public/style.css → reproduced 5s
  run  8  without README.md → reproduced 5s
  run  9  without server.js → error 2s
  run 10  without public/app.js → different-failure 8s
  run 11  without public/index.html → different-failure 8s
  run 12  without server.js → error 2s
verified-1-minimal: Verified 1-minimal for file removal: 3 file(s) removed; removing any one of the 3 remaining non-protected file(s) stopped the failure reproducing (12 container runs). Protected files (package.json, lockfile, Playwright config, the test) were not tried. Verified on the unredacted files.
Removed: public/help.html, public/style.css, README.md
The selection was updated; the next `pack` uses it and records this result.
```

## 4. Pack

```
$ issuecapsule pack --project .
error Selected files contain 1 likely secret(s):
  server.js:12:env-file-value  const demoToken = process.env.TINYCART_API_TOKEN || 'tc_…••••••';
Remove the file from the selection, pass --redact-files, or accept a finding with --accept <id> after checking it.
```

The first attempt is refused because `server.js` contains the token value from `.env`. The demo
then packs with `--redact-files`, which replaces it in the shipped copy (the app still works,
as step 6 shows):

```
$ issuecapsule pack --project . --redact-files --out /tmp/demo-out/tinycart.executable.capsule.tgz
Packed /tmp/demo-out/tinycart.executable.capsule.tgz
  18 KB · sha256 4213b0c6fc731d45fedc2cb74b2d52389591842e54face5270304128122af3a2
  14 files · 3 redaction placeholder(s) · redacted source: public/app.js, server.js
The capsule stays on this machine until you share it yourself.
$ issuecapsule pack --project . --kind evidence --out /tmp/demo-out/tinycart.evidence.capsule.tgz
Packed /tmp/demo-out/tinycart.evidence.capsule.tgz
  14 KB · sha256 e927b2e53513d64f9f221b589f16df98b3bc4df2a55ae2c5821523a3e62e324f
  7 files · 1 redaction placeholder(s)
The capsule stays on this machine until you share it yourself.
```

## 5. Validate and inspect (the receiver; nothing runs)

```
$ issuecapsule validate tinycart.executable.capsule.tgz
✓ valid executable capsule
  warning: Executing this capsule runs its code (tests and any Playwright webServer command) inside the container.
```

`inspect` prints the summary, every project file and the run plan; see the transcript.

## 6. Reproduce in a container

```
$ issuecapsule run tinycart.executable.capsule.tgz --yes
…  (capsule summary as in inspect)
Run plan (nothing has run yet)
  image   mcr.microsoft.com/playwright:v1.63.0-noble
  install npm ci --ignore-scripts --no-audit --no-fund
          network: default bridge (needed to download packages from the registry); timeout 10 min
  test    npx playwright test tests/coupon.spec.js --project chromium --trace on --reporter json,line --retries 0 --workers 1 --output <run>/raw
          network: none; timeout 10 min
  constraints
   - only the capsule project files are mounted (no home directory, SSH keys, cloud credentials or Docker socket)
   - environment contains only CI=1, HOME=/tmp/home and npm cache paths: host variables are not passed
   - all Linux capabilities dropped, no-new-privileges, pids ≤ 512, memory ≤ 2g, cpus ≤ 2
   - test phase: no network, read-only root filesystem, writable /tmp and project directory only
   - runs as an unprivileged user id
   - CA certificate ca-bundle.crt mounted read-only for the install phase only
  success means: "SAVE10 coupon takes 10% off the cart total" fails again with signature 3456255d5af0f096
  warning: Executing this capsule runs its code (tests and any Playwright webServer command) inside the container.
→ install: npm ci --ignore-scripts --no-audit --no-fund
→ test: npx playwright test tests/coupon.spec.js --project chromium --trace on --reporter json,line --retries 0 --workers 1
✓ reproduced  same test failed with the same normalised error
  environment difference: Node v22.23.5 when recorded, v24.20.0 in the container
Image mcr.microsoft.com/playwright@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27
Result and redacted evidence: /tmp/demo-out/repro
Outputs in /tmp/demo-out
```

The same test failed with the same normalised error inside `mcr.microsoft.com/playwright:v1.63.0-noble`,
with no network during the test. The result notes that the container's Node.js differs from the
one used when recording. The machine-readable result is
[`examples/capsules/tinycart.reproduction.json`](../examples/capsules/tinycart.reproduction.json).

## 7. Clean-environment reproduction in CI

The `CI` workflow repeats this on GitHub Actions in two jobs: **make-capsule** records and packs
the capsule and packages the CLI with `npm pack`; **reproduce-clean** runs on a fresh runner with
no checkout, installs the CLI from the tarball, validates, inspects and runs the capsule.

## 8. Look at it

```sh
issuecapsule view examples/capsules/tinycart.executable.capsule.tgz
```

or open the static rendering at https://velutinous.github.io/issuecapsule/demo/.

## A fixed build is not "reproduced"

The Docker end-to-end test fixes the bug (`parseFloat(data.discount)`), packs again with the old
expectation and checks that `run` reports `not reproduced` (exit code 3). A capsule cannot pass
just by failing somehow: the failure signature must match.
