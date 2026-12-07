# Third-party notices

IssueCapsule has **no runtime npm dependencies**. It uses only the Node.js standard library.

It works with, but does not bundle, the following software:

| Software | Used for | Licence | Bundled? |
|---|---|---|---|
| [Node.js](https://nodejs.org) | runtime | MIT and others | no |
| [Playwright](https://github.com/microsoft/playwright) (`@playwright/test`) | the user's own tests; the demo app and end-to-end tests | Apache-2.0 | no (installed by the project being recorded) |
| [Playwright Docker images](https://playwright.dev/docs/docker) `mcr.microsoft.com/playwright` | isolated reproduction (`issuecapsule run`, `minimise`) | Apache-2.0 (Playwright); image contains Ubuntu packages under their own licences | no (pulled by Docker on the user's machine) |
| [Docker](https://www.docker.com) | container runtime for reproduction | Apache-2.0 (Engine) | no |

The trace format that IssueCapsule reads is Playwright's internal trace format. IssueCapsule
contains no Playwright source code; it parses the JSON lines inside the trace archive.

The example app in `examples/tinycart` is original, synthetic and MIT licensed with the rest of
this repository. Its "secrets" are fake values made for the demonstration.
