---
title: Getting Started
description: Apply @mcptoolshop/shipcheck v1.0.11 to any repo in under 30 minutes.
sidebar:
  order: 2
---

## Install

Run directly with zero install via `npx`:

```bash
npx @mcptoolshop/shipcheck init
npx @mcptoolshop/shipcheck audit
```

Or install globally via npm:

```bash
npm install -g @mcptoolshop/shipcheck
```

## Apply to a repo

Full adoption takes about 30 minutes per repository:

### 1. Initialize (2 min)

```bash
npx @mcptoolshop/shipcheck init
```

This auto-detects your repo type and copies the appropriate templates:

- `SHIP_GATE.md` — the 35-item checklist
- `SECURITY.md` — vulnerability reporting template
- `CHANGELOG.md` — change log template
- `SCORECARD.md` — pre/post remediation scoring template

### 2. Fill security baseline (5 min)

- Fill in `SECURITY.md` with your contact email and response timeline
- Add a threat or trust model section to your `README.md`

### 3. Implement error shape (10 min)

At minimum, all user-facing errors should return this structured shape:

```json
{
  "code": "INPUT_TEXT_EMPTY",
  "message": "Text must not be empty",
  "hint": "Provide at least one character",
  "retryable": false
}
```

For CLI, MCP, and desktop apps, add Tier 2 exit codes (`0`, `1`, `2`, `3`) and a typed error base class.

### 4. Update docs (5 min)

- Ensure `README.md` is current
- Add or update `CHANGELOG.md`
- Verify `LICENSE` exists
- Confirm `--help` output is accurate (for CLIs)

### 5. Shipping hygiene (5 min)

- Add a `verify` script (build + test)
- Confirm manifest version matches the release tag
- Enable dependency scanning in CI and commit a lockfile

### 6. Review the gate (3 min)

Open `SHIP_GATE.md` and mark every line:

- `[x]` — done (with date)
- `SKIP: reason` — not applicable to this repo
- `[ ]` — still needs work

### 7. Audit

```bash
npx @mcptoolshop/shipcheck audit
```

Exits `0` when all hard gates pass. Exits `1` if gaps remain.

### 8. Dogfood check (Gate F, optional)

If your org uses [testing-os](https://github.com/dogfood-lab/testing-os) for verification, check Gate F:

```bash
npx @mcptoolshop/shipcheck dogfood --repo org/repo --surface cli
```

This verifies that a fresh, passing dogfood record exists.

### 9. Front-door check (Gate G, optional)

Verify that your `README.md`, `AGENTS.md`, and `llms.txt` claims match live repository evidence (uses optional peer `@mcptoolshop/site-theme` >=2.0.0; skips cleanly with exit `0` when absent):

```bash
npx @mcptoolshop/shipcheck front-door
```

### 10. Executed artifact gates (Gates H–M)

`audit` tallies checkboxes; Gates `H–M` execute directly against your tarballs, lockfiles, manifests, and workflows and exit `1` on real defects:

```bash
npx @mcptoolshop/shipcheck pack
npx @mcptoolshop/shipcheck secrets
npx @mcptoolshop/shipcheck manifest
npx @mcptoolshop/shipcheck security-docs
npx @mcptoolshop/shipcheck ci
npx @mcptoolshop/shipcheck deps
```

Pass `SHIPCHECK_JSON=1` or `--json` for machine-readable output. See the [Reference](/shipcheck/handbook/reference/) page for all flags and enforcement modes.
