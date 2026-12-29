---
title: Handbook
description: Complete guide to applying @mcptoolshop/shipcheck v1.0.11 product standards and release gates.
sidebar:
  order: 0
---

Welcome to the Shipcheck handbook — the complete guide to applying `@mcptoolshop/shipcheck` v1.0.11 product standards and release gates to any repository.

<div class="sc-cta-row">
  <a class="sc-cta-primary" href="/shipcheck/handbook/getting-started/">Getting Started →</a>
  <a class="sc-cta-secondary" href="/shipcheck/handbook/ship-gate/">Ship Gate Checklist</a>
  <a class="sc-cta-link" href="/shipcheck/">← Shipcheck Home</a>
</div>

## Gate architecture

Shipcheck v1.0.11 organizes release readiness across four complementary gate tiers:

<div class="sc-gate-grid">
  <div class="sc-gate-card">
    <div class="sc-gate-card-head">
      <h3>Hard Gates A–D</h3>
      <span class="sc-gate-pill">31 items</span>
    </div>
    <p>Release-blocking checklist across Security Baseline (8), Error Handling (7), Operator Docs (7), and Shipping Hygiene (9). Every applicable item must pass before release.</p>
  </div>
  <div class="sc-gate-card">
    <div class="sc-gate-card-head">
      <h3>Soft Gate E</h3>
      <span class="sc-gate-pill">4 items</span>
    </div>
    <p>Identity checks (logo, translations, landing page, and repository metadata) that define a polished product without blocking a ship.</p>
  </div>
  <div class="sc-gate-card">
    <div class="sc-gate-card-head">
      <h3>Optional Gates F–G</h3>
      <span class="sc-gate-pill">dogfood · front-door</span>
    </div>
    <p>Gate F verifies a fresh <code>testing-os</code> dogfood record. Gate G audits <code>README</code>, <code>AGENTS.md</code>, and <code>llms.txt</code> claims through <code>@mcptoolshop/site-theme/front-door</code>.</p>
  </div>
  <div class="sc-gate-card">
    <div class="sc-gate-card-head">
      <h3>Executed Artifact Gates H–M</h3>
      <span class="sc-gate-pill">6 CLI verifiers</span>
    </div>
    <p>Machine checks that inspect real build artifacts: <code>pack</code> (H), <code>secrets</code> (I), <code>manifest</code> (J), <code>security-docs</code> (K), <code>ci</code> (L), and recursive <code>deps</code> audit (M).</p>
  </div>
</div>

## What's inside

- **[Beginners](/shipcheck/handbook/beginners/)** — New to Shipcheck? Start here
- **[Getting Started](/shipcheck/handbook/getting-started/)** — Run `npx @mcptoolshop/shipcheck` and apply standards in 30 minutes
- **[Ship Gate](/shipcheck/handbook/ship-gate/)** — The 35-item checklist (31 hard gates A–D + 4 soft gates E)
- **[Error Contract](/shipcheck/handbook/error-contract/)** — Tier 1 error shape and Tier 2 exit codes
- **[Reference](/shipcheck/handbook/reference/)** — Templates, scorecard, and CLI command flags

## What is Shipcheck?

"Done" used to mean the code works. That is not enough. A product combines working code with security posture, structured error handling, operator docs, clear identity, and verified shipping artifacts.

The Ship Gate states **what** must be true rather than **how** to build it. Applicability tags (`[all]`, `[npm]`, `[mcp]`, `[cli]`, `[desktop]`, `[vsix]`, `[container]`) prevent checkbox shame on repositories where specific items do not apply, while executed gates `H–M` verify real tarballs, manifests, workflows, and dependency trees directly.
