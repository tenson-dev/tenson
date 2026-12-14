# Security Policy

## Supported Versions

Security fixes are maintained on the latest `0.x` release line and the `main` branch.

| Version          | Supported |
| :--------------- | :-------- |
| `0.1.x` / `main` | Yes       |
| `< 0.1.0`        | No        |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues or pull requests.**

Instead, report vulnerabilities privately through one of the following channels:

1. **GitHub Private Vulnerability Reporting** (preferred): open a private advisory at `https://github.com/huanancaoo/tanstack-admin/security/advisories/new`.
2. **Email**: send details to `huanan.caoo@gmail.com` with the subject `[Security] TanStack Admin: <short summary>`.

Please include:

- A clear description of the vulnerability and affected component (for example `apps/api`, `apps/admin`, `packages/db`, or Docker deployment configuration).
- Reproduction steps, proof-of-concept request/payload, or affected commit/version.
- Impact assessment and any suggested remediation if known.

## Response Timeline

- **Acknowledgment**: within 3 business days.
- **Triage & Assessment**: within 7 business days.
- **Remediation & Disclosure**: we coordinate a fix and release advisory with the reporter before public disclosure.

## Security Scope Notes

- Never commit `.env` files, real `AUTH_SECRET`, `FIELD_ENCRYPTION_KEY`, `BLIND_INDEX_KEY`, S3 keys, or SMTP credentials.
- Production deployments must set strong unique secrets, serve traffic over HTTPS behind a reverse proxy, and isolate PostgreSQL, Redis, and object storage on a private network.
- Automated CodeQL SAST uploads in `.github/workflows/security.yml` require GitHub Code Scanning (free on public repositories, or GitHub Advanced Security / Code Security on private repositories). Pull request runs use read-only `security-events: read` permissions, while default-branch and scheduled runs request `security-events: write`. Secret scanning runs the pinned open-source Gitleaks CLI container over the full PR commit range (and full repository history on default-branch/scheduled runs, honoring audited historical test-fixture entries in `.gitleaksignore`) without requiring an organization `GITLEAKS_LICENSE`.
