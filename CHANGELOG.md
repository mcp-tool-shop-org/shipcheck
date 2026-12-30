# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

## [1.0.13] - 2026-12-29

### Performance

- **Concurrent async `npm pack` workers in Publish and Secrets gates (`bin/shipcheck.mjs`, `#50`).** Replaced synchronous `npm pack` loops with a bounded two-worker async pool preserving deterministic result ordering across monorepo packages. Note: internal testing helpers (`runPublishGate`, `runSecretsGate`) are now async and return Promises.

## [1.0.12] - 2026-12-29

### Security

- **Isolated `npm audit` and child process environments from untrusted `.npmrc` files (`#48`).** Added allowlisted `buildSanitizedChildEnv` stripping secret/token/auth/proxy and `npm_config_*` env vars across `defaultAuditRunner`, `defaultPackRunner`, `defaultListTags`, and `parseGitRemote`; `defaultAuditRunner` stages only containment-verified `package.json` + lockfiles into a clean temp directory with distinct empty `user.npmrc` / `global.npmrc`, `--ignore-scripts`, and pinned `--registry=https://registry.npmjs.org`.

## [1.0.11] - 2026-12-29

### Security & Performance

- **Prevented lifecycle script execution in `defaultPackRunner` (`#46`).** Passes `--ignore-scripts` and `npm_config_ignore_scripts=true` so `shipcheck pack` and `shipcheck secrets` never execute untrusted `prepack` scripts.
- **Canonical path containment & GitHub slug hardening (`#46`).** Enforced canonical `resolveCanonical`/`isWithinDir` root containment across workspace globbing, `runPublishGate`, and `defaultSecretFileReader`; hardened GitHub owner/repo validation and `encodeURIComponent` in `defaultAlertsChecker`.
- **Faster registry provenance & dependency gates (`#46`).** Targeted single-version npm registry endpoints with safe `Object.hasOwn` legacy fallback and added bounded async concurrency (`concurrency = 4`) overlapped with alerts checking in `runDepsGate`.
- **Workflow & site hardening (`#42`, `#44`, `#45`).** Hardened `.github/workflows/repomesh-broadcast.yml` (JSON-escaped provenance script, `gh auth setup-git`, temp-dir cleanup trap, zero plaintext tokens in git remote URLs), upgraded `site/` to `@mcptoolshop/site-theme@^2.4.1`, cleared site audit findings (`0` vulnerabilities), and applied Stitch UX/a11y improvements.

## [1.0.10] - 2026-12-08

### Security & Hardening

- Hardened GitHub Actions workflows with SHA-pinned actions, least-privilege permissions, Dependabot config, and OpenSSF Scorecard / Best Practices compliance.
- Added `fast-check` property-based fuzz tests (`test/fuzz.test.js`) and tightened verification/security-docs checks in `bin/shipcheck.mjs`.
- Updated `site/` dependencies and lockfiles (`astro` 7.4.12, `postcss-selector-parser` override, and transitive security bumps) plus Atlas 1.28.0 pin.

## [1.0.9] - 2026-10-14

### Changed

- Test fixtures build fake credentials at runtime so secret scanners do not flag them.

## [1.0.8] - 2026-07-07

### Added

Three more Ship Gate lines converted from human-checked boxes into **executed
checks** — code that reads the real artifact and exits 1 on the real defect,
following the Gate H template. Each ships with a RED meta-test that mutates the
protected thing and asserts the gate fires (a gate that only passes on a good
repo is not verified). All three are wired into `verify`.

- **Gate I — `shipcheck secrets`** (converts A3 "No secrets in source"). Scans
  every publishable package's **tarball surface** (the same `npm pack` file set as
  Gate H) for high-signal credentials — provider-prefixed API keys, tokens, and
  private-key blocks. Matches are **redacted** (a scanner that echoes a key into a
  public CI log is itself the leak); a `shipcheck-allow-secret` inline comment
  whitelists a documented example. Exits 1 if any credential would ship.
- **Gate J — `shipcheck manifest`** (converts D6, D7, D2). Executes three
  release-hygiene facts: every publishable package sets `engines.node` /
  `requires-python` (D6); a lockfile is committed (D7); the manifest version is not
  **behind** the newest released git tag (D2, with `--expect <version>` for strict
  release-time exact-match). D2 is the portable, inheritable form of the ad-hoc
  "verify tag matches package.json" step that today lives only in shipcheck's own
  `release.yml`; it skips cleanly when no git tags are present.
- **Gate K — `shipcheck security-docs`** (converts A1, A2). Verifies SECURITY.md
  exists (`./`, `.github/`, or `docs/`) with a real reporting contact — not an
  empty stub that ticks the box green — and that the README states a trust/threat
  model with a substantive body. Honest ceiling, disclosed not faked: it checks
  **presence + contact**, not whether the threat model is correct or complete
  (that needs a separate-family verifier — named as residual).
- **Gate L — `shipcheck ci`** (converts provenance/OIDC + D3-*config*). Reads
  `.github/workflows` and executes two facts: every `npm publish` workflow uses
  OIDC trusted publishing (`id-token: write`) **and** `--provenance` (the config /
  intent layer), and a recognized vulnerability scanner is *configured* in CI or
  dependabot is present. `--registry <pkg>[@<ver>]` adds the **outcome** layer,
  confirming the published tarball actually carries a provenance attestation on
  npm — intent **and** outcome, two complementary layers rather than a choice
  between them.
- **Gate M — `shipcheck deps`** (the dependency-security OUTCOME). Gate L's
  dependency-scan check only proves a scanner is *configured* — a repo can pass it
  while a whole subtree is unaudited and vulnerability alerting is switched off.
  Gate M reads the real trees and the real advisory database: it runs `npm audit`
  in **every** lockfile'd tree (root **and** subtrees like `site/`, not just the
  root — the same monorepo blind spot D5 had) and fails on anything at/above
  `--level` (default high); and it checks whether GitHub Dependabot **alerts are
  even enabled** for the repo — a repo with alerting off has no monitoring at all.
  `--publishable` scopes to non-private (shipped) trees; `--no-alerts` skips the
  GitHub check; `--level low|moderate|high|critical` sets the floor. `verify` runs
  `deps --publishable --no-alerts` so the shipped surface is gated deterministically.

### Security

- **shipcheck's own `site/` landing page had 7 high-severity vulnerabilities** that
  a root-only audit never saw (root is zero-dep; the Astro build subtree was
  unaudited). **All 7 are now fixed.** Six went with semver-compatible `npm audit
  fix`; the seventh (Astro Host-header SSRF, GHSA-2pvr-wf23-7pc7, patched in Astro
  6.4.6) needed a real upgrade — a *targeted* one, not the `--force` jump to Astro 7
  that broke the docs build: Astro `^6.4.6` + `@astrojs/starlight` `^0.40.0`, the
  Starlight-0.39 sidebar-config migration (`autogenerate` wrapped in `items`), and a
  `vite: ^7.3.2` override (Astro 6 declares vite 7, but vite 8 leaked in and broke
  the `@tailwindcss/vite` rolldown binding). Build verified; `shipcheck deps` is
  green across both trees. Four low-severity build-time advisories remain (below the
  `high` gate threshold).
- **shipcheck's Dependabot vulnerability alerts were disabled** — the reason vulns
  accrue unnoticed. Enabling requires an org-repo settings change (owner action):
  `gh api -X PUT repos/mcp-tool-shop-org/shipcheck/vulnerability-alerts`. Alerts are
  free (no CI minutes, no PRs) and are distinct from the auto-update-PR bot the org
  rules restrict.

### Fixed

- **`--json` now emits pure JSON** on every gate (`pack`, `front-door`, `secrets`,
  `manifest`, `security-docs`, `ci`) — the human-readable header line is suppressed
  in `--json` mode, so the entire stdout parses. Previously a header preceded the
  JSON, forcing consumers to hunt for the `{` line.

### Notes

- Every gate exposes a pure, injectable core (`runSecretsGate` / `runManifestGate`
  / `runSecurityDocsGate` / `runCiGate`, plus the sub-checks) so unit + RED
  meta-tests never shell out; real-artifact integration tests exercise the CLI end
  to end. ~55 new tests.
- **D4 (automated dependency-update mechanism) deliberately left attested.** The
  org's own `github-actions` rule says *don't add dependabot unless explicitly
  requested* — a hard executed gate that failed a repo for lacking an update bot
  would punish repos for following that policy. This checklist-vs-policy conflict
  is a decision, not a coding gap; recorded in `docs/executed-vs-attested-audit.md`.

## [1.0.7] - 2026-07-07

### Added
- **Gate H — publish surface**: `shipcheck pack` runs `npm pack --dry-run` on
  every publishable workspace package (npm `workspaces` or `pnpm-workspace.yaml`)
  and fails if any tarball is missing its README or LICENSE, if a `files[]` entry
  does not resolve, or if `package.json` has no `license` field. This **executes**
  the check that Ship Gate D5 previously only asserted — closing the monorepo
  blind spot where the root package is verified but the N *published* packages are
  not. It found six packages shipping without a LICENSE (and two without a README)
  that a green D5 checkbox had waved through. Wired into `verify` so shipcheck
  holds itself to the gate; `runPublishGate` / `discoverPublishablePackages`
  exported for programmatic use.

## [1.0.6] - 2026-06-16

### Added
- **Gate G — AI-native front door**: `shipcheck front-door` verifies a repo's
  README / AGENTS.md / llms.txt by consuming the `front-door` verifier shipped in
  `@mcptoolshop/site-theme` (>=2.0.0). Maps the verifier's risk-ordered scorecard
  (contradicted > unbacked > stale > bloat > hygiene > style) into a shipcheck
  dimension, prints a counts-by-severity summary + gate verdict, and exits 1 when
  the front-door gate fails (`scorecard.gate.pass === false`).
- `@mcptoolshop/site-theme` as an **optional peer dependency** (a hard dependency
  would pull astro/vite/sharp — ~280 packages — into this zero-dep CLI). When it is
  not installed the gate SKIPS gracefully (exit 0) and never crashes the audit.
- Tests for `summarizeFrontDoor` (scorecard mapping) and `runFrontDoorGate`
  (pass / fail / skip paths via an injected loader, plus CLI E2E).

## [1.0.5] - 2026-03-25

### Added
- `--version` / `-V` CLI flag (reads from package.json)
- 4 version consistency tests

## [1.0.1] - 2026-02-27

### Added
- Trust model paragraph in README (Ship Gate A2)
- Structured error shape in CLI — `fail()` with code/message/hint (Ship Gate B1)
- Proper exit codes: 0 ok, 1 user error, 2 runtime error (Ship Gate B2)
- `verify` script in package.json (Ship Gate D1)
- CI workflow with npm audit (Ship Gate D3)
- CHANGELOG.md included in npm tarball (Ship Gate D5)
- package-lock.json committed (Ship Gate D7)
- SHIP_GATE.md filled with actual audit results (23/31 checked, 14 skipped, 100% pass)

### Changed
- Scorecard in README reflects actual `shipcheck audit` results, not estimates

## [1.0.0] - 2026-02-27

### Overview

**First stable release.** Product standards for MCP Tool Shop, extracted from the mcp-voice-soundboard remediation.

### Added

- **Ship Gate** — 27 hard-gate + 4 soft-gate pre-release checklist with applicability tags
- **Error Contract** — 2-tier structured error standard (shape mandatory everywhere, base type for CLI/MCP/desktop)
- **Error Code Registry** — namespaced prefixes, stable once released, each maps to exit code + default hint
- **Security Baseline** template — report email, response timeline, threat scope
- **Handbook** template — operational field manual skeleton for complex tools
- **Scorecard** template — pre/post remediation scoring
- **ADOPTION.md** — apply shipcheck to any repo in <30 minutes

### Reference implementation

- [mcp-voice-soundboard](https://github.com/mcp-tool-shop-org/mcp-voice-soundboard) — first repo to pass Ship Gate (46/50)
