# Security policy

IssueCapsule handles two sensitive things: data leaving a developer's machine, and code
arriving on someone else's. The threat model is in [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).

## Supported versions

| Version | Supported |
|---|---|
| 0.1.x beta | yes |

## Reporting a vulnerability

Please report privately through
[GitHub security advisories](https://github.com/velutinous/issuecapsule/security/advisories/new).
Do not open a public issue for a vulnerability, and do not attach real capsules containing
private data.

Useful reports include: a capsule that passes `validate` but escapes the run directory or the
container constraints; a viewer issue that executes capsule content; data that `record` or
`pack` captures despite the documented defaults; a redaction bypass for a common credential
format.

This is a beta maintained by one person. I aim to acknowledge reports within 7 days.

## Known limitations (not vulnerabilities)

Automated redaction is imperfect and screenshots are not redacted; capsule code runs inside a
container, not a VM; the install phase has network access; capsules are not signed. See the
security model for details.
