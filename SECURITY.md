# Security policy

Emulator Console is a local development tool. It holds access to your local emulators' keys and request data, so we treat any way for another machine, web page, or local user to reach it as a vulnerability.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's "Report a vulnerability" button on the repository's Security tab. Don't open a public issue. Include steps to reproduce, the Emulator Console version, and your OS.

We aim to acknowledge reports within 5 business days.

## In scope

- Reaching the console API, WebSocket, or recording proxy from another machine, from a web page (CSRF, DNS rebinding), or from another local OS user on Linux.
- Secrets that should be redacted appearing in the stored request log or bug reports.
- Path traversal or arbitrary file reads through the console API.

## Out of scope

- The AWS Emulator itself: report those to [aws/aws-emulator](https://github.com/aws/aws-emulator).
- Running Emulator Console with `--allow-browser-origins` or `--allow-other-users`, which knowingly relax protections.
- Other local users on macOS and Windows, where the per-user connection check isn't available.
