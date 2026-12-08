# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 1.0.x   | Yes       |
| < 1.0   | No        |

## Reporting a Vulnerability

Please report security vulnerabilities privately via [GitHub Security Advisories](https://github.com/mcp-tool-shop-org/shipcheck/security/advisories/new) or by email at **64996768+mcp-tool-shop@users.noreply.github.com**. Please do not file public issues for security vulnerabilities.

Include:
- Description of the vulnerability
- Steps to reproduce
- Version affected
- Potential impact

### Response Timeline

| Step | Target |
|------|--------|
| Acknowledge report | 48 hours |
| Assess severity | 7 days |
| Release fix / coordinated disclosure | 90 days |

## Scope

`@mcptoolshop/shipcheck` is a CLI tool, standard templates, and release-gate library (`bin/shipcheck.mjs`).

- **Data touched:** Reads local repository manifests (`package.json`, `pyproject.toml`, `pnpm-workspace.yaml`), lockfiles, `SHIP_GATE.md`, `README.md`, `SECURITY.md`, and `.github/workflows/*.yml` in the target working directory; writes template files (`SHIP_GATE.md`, `SECURITY.md`, `CHANGELOG.md`, `SCORECARD.md`) on `shipcheck init`.
- **Network egress:** Off by default for local gates (`init`, `audit`, `front-door`, `pack`, `secrets`, `manifest`, `security-docs`). Opt-in network checks: `shipcheck dogfood` fetches public records from `dogfood-lab/testing-os`, `shipcheck ci --registry` queries `registry.npmjs.org`, and `shipcheck deps` checks npm advisories and GitHub Dependabot alert status when a GitHub token is provided.
- **No secrets stored or transmitted:** `shipcheck secrets` redacts detected credential patterns and never logs raw secrets.
- **No telemetry** is collected or sent.
