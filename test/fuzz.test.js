import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import fc from "fast-check";
import {
  evaluateDogfoodGate,
  summarizeFrontDoor,
  runPublishGate,
  discoverPublishablePackages,
  scanTextForSecrets,
  runSecretsGate,
  checkEngines,
  checkLockfile,
  checkVersionTag,
  runManifestGate,
  parseSemver,
  checkSecurityMd,
  checkThreatModel,
  runSecurityDocsGate,
  checkProvenanceConfig,
  checkProvenancePublished,
  checkDependencyScan,
  runCiGate,
  countAtOrAbove,
  runDepsGate,
} from "../bin/shipcheck.mjs";

const BIN = join(import.meta.dirname, "..", "bin", "shipcheck.mjs");

function runCli(args, cwd, env = {}) {
  try {
    const stdout = execFileSync("node", [BIN, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...env },
      timeout: 10_000,
    });
    return { stdout, stderr: "", exitCode: 0 };
  } catch (err) {
    return {
      stdout: err.stdout || "",
      stderr: err.stderr || "",
      exitCode: err.status ?? 1,
    };
  }
}

describe("property-based fuzz tests (fast-check)", () => {
  it("evaluateDogfoodGate never throws, resists prototype keys, and rejects invalid timestamps", () => {
    const protoKeys = fc.constantFrom("constructor", "toString", "valueOf", "__proto__", "hasOwnProperty");
    const keyArb = fc.oneof(protoKeys, fc.string({ maxLength: 32 }));
    const freshnessArb = fc.oneof(
      fc.integer({ min: -10, max: 365 }),
      fc.constantFrom(NaN, Infinity, -Infinity, 0),
    );
    const tsArb = fc.oneof(
      fc.constantFrom(undefined, null, "", "not-a-date", "2020-01-01T00:00:00Z"),
      fc.integer({ min: 0, max: 3650 }).map((d) => new Date(Date.now() - d * 86_400_000).toISOString()),
    );

    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.constant(undefined), fc.dictionary(keyArb, fc.anything())),
        keyArb,
        keyArb,
        freshnessArb,
        (index, repo, surface, freshnessDays) => {
          const res = evaluateDogfoodGate(index, repo, surface, freshnessDays);
          assert.equal(typeof res.pass, "boolean");
          if (res.pass) {
            assert.ok(Number.isFinite(res.ageDays));
          } else {
            assert.equal(typeof res.reason, "string");
          }
        },
      ),
      { numRuns: 150 },
    );

    fc.assert(
      fc.property(tsArb, freshnessArb, (finishedAt, freshnessDays) => {
        const idx = {
          "org/repo": {
            cli: {
              run_id: "r-1",
              verified: "pass",
              verification_status: "accepted",
              finished_at: finishedAt,
            },
          },
        };
        const res = evaluateDogfoodGate(idx, "org/repo", "cli", freshnessDays);
        const parsed = finishedAt == null || finishedAt === "" ? NaN : new Date(finishedAt).getTime();
        if (!Number.isFinite(parsed)) {
          assert.equal(res.pass, false);
          assert.equal(res.reason, "DOGFOOD_INVALID_TIMESTAMP");
        }
      }),
      { numRuns: 100 },
    );
  });

  it("summarizeFrontDoor always returns finite counts and <= 5 topFindings on arbitrary input", () => {
    const sevArb = fc.constantFrom("contradicted", "unbacked", "stale", "bloat", "hygiene", "style", "unknown");
    const findingArb = fc.record({
      severity: sevArb,
      file: fc.string({ maxLength: 30 }),
      title: fc.string({ maxLength: 60 }),
    });
    const scorecardArb = fc.oneof(
      fc.anything(),
      fc.record({
        findings: fc.array(findingArb, { maxLength: 15 }),
        counts: fc.record({
          total: fc.oneof(fc.integer({ min: 0, max: 20 }), fc.constantFrom(NaN, -1, "bad")),
          bySeverity: fc.dictionary(sevArb, fc.oneof(fc.integer({ min: 0, max: 20 }), fc.constantFrom(NaN, -5, "x"))),
        }),
        gate: fc.record({
          pass: fc.boolean(),
          failing: fc.oneof(fc.integer({ min: 0, max: 20 }), fc.constantFrom(NaN, -2, null)),
          reason: fc.oneof(fc.string(), fc.constant(null)),
        }),
      }),
    );

    fc.assert(
      fc.property(scorecardArb, (sc) => {
        const s = summarizeFrontDoor(sc);
        assert.equal(typeof s.pass, "boolean");
        assert.equal(typeof s.reason, "string");
        assert.ok(Number.isFinite(s.failing) && s.failing >= 0);
        assert.ok(Number.isFinite(s.total) && s.total >= 0);
        assert.ok(s.topFindings.length <= 5);
        for (const v of Object.values(s.bySeverity)) {
          assert.ok(Number.isFinite(v) && v >= 0);
        }
      }),
      { numRuns: 150 },
    );
  });

  it("scanTextForSecrets detects injected synthetic secrets and always redacts them", () => {
    const alnum = fc.stringMatching(/^[0-9A-Za-z]{36}$/);
    const upper = fc.stringMatching(/^[0-9A-Z]{16}$/);
    const safeChunk = fc.string({ maxLength: 40 }).map((s) => s.replace(/[\r\n]|shipcheck-allow-secret/g, " "));

    fc.assert(
      fc.property(safeChunk, safeChunk, upper, alnum, fc.boolean(), (pre, post, awsTail, ghTail, allow) => {
        // Construct synthetic tokens dynamically so source contains no static credential literals
        const awsSecret = "AKIA" + awsTail;
        const ghSecret = "ghp_" + ghTail;
        const suffix = allow ? " shipcheck-allow-secret" : "";
        const text = `${pre} ${awsSecret} ${post}${suffix}\n${pre} ${ghSecret}${suffix}`;
        const findings = scanTextForSecrets(text);
        if (allow) {
          assert.deepEqual(findings, []);
        } else {
          assert.ok(findings.some((f) => f.ruleId === "aws-access-key"));
          assert.ok(findings.some((f) => f.ruleId === "github-token"));
          for (const f of findings) {
            assert.ok(!f.redacted.includes(awsSecret));
            assert.ok(!f.redacted.includes(ghSecret));
            assert.ok(f.redacted.includes("*"));
          }
        }
      }),
      { numRuns: 100 },
    );

    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (arbitrary) => {
        const findings = scanTextForSecrets(arbitrary);
        assert.ok(Array.isArray(findings));
      }),
      { numRuns: 100 },
    );
  });

  it("parseSemver and checkVersionTag handle arbitrary strings and overflowing numbers safely", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 600 }), (raw) => {
        const parsed = parseSemver(raw);
        if (parsed !== null) {
          assert.equal(parsed.length, 3);
          for (const part of parsed) {
            assert.ok(Number.isSafeInteger(part) && part >= 0);
          }
        }
      }),
      { numRuns: 150 },
    );

    const semverTuple = fc.tuple(
      fc.integer({ min: 0, max: 50 }),
      fc.integer({ min: 0, max: 50 }),
      fc.integer({ min: 0, max: 50 }),
    );
    fc.assert(
      fc.property(semverTuple, fc.array(semverTuple, { maxLength: 8 }), (cur, tagTuples) => {
        const ver = cur.join(".");
        const tags = tagTuples.map((t) => `v${t.join(".")}`);
        const res = checkVersionTag(ver, tags);
        assert.ok(["pass", "fail", "skip"].includes(res.status));
        if (tags.length === 0) {
          assert.equal(res.status, "skip");
        } else {
          const behindAny = tagTuples.some(
            (t) => t[0] > cur[0] || (t[0] === cur[0] && (t[1] > cur[1] || (t[1] === cur[1] && t[2] > cur[2]))),
          );
          assert.equal(res.status, behindAny ? "fail" : "pass");
        }
      }),
      { numRuns: 150 },
    );
  });

  it("runPublishGate and discoverPublishablePackages tolerate malformed workspaces and files[]", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "shipcheck-fuzz-pub-"));
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.oneof(fc.constant("packages/*"), fc.integer(), fc.constant({ packages: "bad" }), fc.constant(["packages/*"])),
          fc.oneof(fc.constant("!test/**"), fc.constant(["README.md", "!ignored/**"]), fc.constant("dist"), fc.constant(123)),
          async (workspacesVal, filesVal) => {
            const sub = mkdtempSync(join(tmp, "case-"));
            try {
              writeFileSync(join(sub, "package.json"), JSON.stringify({
                name: "@x/fuzz",
                version: "1.0.0",
                license: "MIT",
                workspaces: workspacesVal,
                files: filesVal,
              }));
              writeFileSync(join(sub, "README.md"), "# Fuzz");
              writeFileSync(join(sub, "LICENSE"), "MIT");
              const pkgs = discoverPublishablePackages(sub);
              assert.ok(Array.isArray(pkgs));
              const res = await runPublishGate({
                root: sub,
                packRunner: () => ["package.json", "README.md", "LICENSE"],
              });
              assert.ok(["pass", "fail", "skip"].includes(res.status));
            } finally {
              rmSync(sub, { recursive: true, force: true });
            }
          },
        ),
        { numRuns: 40 },
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("checkSecurityMd, checkThreatModel, and checkProvenanceConfig handle arbitrary text", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), fc.string({ maxLength: 300 }), (secText, readmeText) => {
        const res = runSecurityDocsGate({
          root: "/fuzz",
          exists: () => true,
          readFile: (p) => (p.endsWith("SECURITY.md") ? secText : readmeText),
        });
        assert.ok(["pass", "fail"].includes(res.status));
        assert.equal(res.checks.length, 2);
      }),
      { numRuns: 100 },
    );

    // Substantive Trust model following an empty ## Security heading must pass
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z0-9 ]{25,60}$/), (body) => {
        const readme = `# App\n\n## Security\n\n## Trust model\n\n${body}\n`;
        const r = checkThreatModel("/fuzz", {
          exists: (p) => p.endsWith("README.md"),
          readFile: () => readme,
        });
        assert.equal(r.status, "pass");
      }),
      { numRuns: 50 },
    );

    fc.assert(
      fc.property(
        fc.array(fc.record({ name: fc.string({ minLength: 1, maxLength: 20 }), text: fc.string({ maxLength: 200 }) }), { maxLength: 5 }),
        (workflows) => {
          const r = checkProvenanceConfig(workflows);
          assert.ok(["pass", "fail", "skip"].includes(r.status));
        },
      ),
      { numRuns: 100 },
    );
  });

  it("checkProvenancePublished resists prototype keys and malformed specs/payloads", async () => {
    const specArb = fc.oneof(
      fc.constantFrom("", "   ", "@scope/pkg", "@scope/pkg@", "@scope/pkg@constructor", "@scope/pkg@toString", "pkg@1.0.0"),
      fc.string({ maxLength: 40 }),
    );
    await fc.assert(
      fc.asyncProperty(specArb, async (spec) => {
        const r = await checkProvenancePublished(spec, async () => ({
          ok: true,
          status: 200,
          json: async () => ({ "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { dist: {} } } }),
        }));
        assert.ok(["pass", "fail", "skip"].includes(r.status));
        if (spec.endsWith("@constructor") || spec.endsWith("@toString")) {
          assert.equal(r.status, "fail");
        }
      }),
      { numRuns: 60 },
    );
  });

  it("countAtOrAbove always returns finite non-negative numbers and respects severity monotonicity", () => {
    const sevLevels = ["info", "low", "moderate", "high", "critical"];
    const badVal = fc.oneof(fc.integer({ min: -5, max: 50 }), fc.constantFrom(NaN, Infinity, -Infinity, "abc", null, undefined, {}));
    const metaArb = fc.record({
      info: badVal,
      low: badVal,
      moderate: badVal,
      high: badVal,
      critical: badVal,
    });

    fc.assert(
      fc.property(metaArb, fc.oneof(fc.constantFrom(...sevLevels), fc.string({ maxLength: 15 })), (meta, level) => {
        const c = countAtOrAbove(meta, level);
        assert.ok(Number.isFinite(c) && c >= 0);
      }),
      { numRuns: 150 },
    );

    fc.assert(
      fc.property(
        fc.record({
          info: fc.nat(20),
          low: fc.nat(20),
          moderate: fc.nat(20),
          high: fc.nat(20),
          critical: fc.nat(20),
        }),
        (meta) => {
          const counts = sevLevels.map((lvl) => countAtOrAbove(meta, lvl));
          for (let i = 1; i < counts.length; i++) {
            assert.ok(counts[i] <= counts[i - 1], `Expected ${sevLevels[i]} <= ${sevLevels[i - 1]}`);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("checkEngines, checkLockfile, checkSecurityMd, and checkDependencyScan handle arbitrary inputs", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ name: fc.string({ minLength: 1, maxLength: 20 }), node: fc.option(fc.string({ maxLength: 15 }), { nil: undefined }) }), { maxLength: 4 }),
        fc.boolean(),
        fc.boolean(),
        (pkgs, isNpm, hasLock) => {
          const eng = checkEngines(pkgs.map((p) => ({ name: p.name, pj: p.node !== undefined ? { engines: { node: p.node } } : {} })));
          assert.ok(["pass", "fail", "skip"].includes(eng.status));
          const lck = checkLockfile("/fuzz", { exists: () => hasLock, isNpm, isPypi: false });
          assert.ok(["pass", "fail", "skip"].includes(lck.status));
        },
      ),
      { numRuns: 50 },
    );

    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), fc.boolean(), (text, existsFlag) => {
        const smd = checkSecurityMd("/fuzz", { exists: () => existsFlag, readFile: () => text });
        assert.ok(["pass", "fail"].includes(smd.status));
        const dep = checkDependencyScan("/fuzz", [{ name: "ci.yml", text }], { exists: (p) => p.endsWith("package.json") && existsFlag });
        assert.ok(["pass", "fail", "skip"].includes(dep.status));
      }),
      { numRuns: 50 },
    );
  });

  it("runSecretsGate, runManifestGate, runCiGate, and runDepsGate compose cleanly under fuzzing", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        async (hasPkg, hasLock, hasScanner) => {
          const exists = (p) => {
            const norm = p.replace(/\\/g, "/");
            if (norm.endsWith("package.json")) return hasPkg;
            if (norm.endsWith("package-lock.json")) return hasLock;
            return false;
          };
          const m = runManifestGate({
            root: "/fuzz",
            discover: () => (hasPkg ? [{ dir: "/fuzz", name: "@x/fuzz", pj: { version: "1.0.0", engines: { node: ">=18" } } }] : []),
            listTags: () => ["v1.0.0"],
            exists,
            readPyproject: () => ({ hasProject: false }),
            rootVersion: "1.0.0",
          });
          assert.ok(["pass", "fail", "skip"].includes(m.status));

          const c = await runCiGate({
            root: "/fuzz",
            readWorkflows: () => (hasScanner ? [{ name: "ci.yml", text: "run: npm audit" }] : []),
            exists,
          });
          assert.ok(["pass", "fail", "skip"].includes(c.status));

          const s = await runSecretsGate({
            root: "/fuzz",
            discover: () => (hasPkg ? [{ dir: "/fuzz", name: "@x/fuzz", pj: {} }] : []),
            listFiles: () => ["index.js"],
            readFile: () => "export const ok = true;",
          });
          assert.ok(["pass", "skip"].includes(s.status));

          const d = await runDepsGate({
            root: "/fuzz",
            findTrees: () => (hasPkg && hasLock ? ["/fuzz"] : []),
            auditRunner: () => ({ metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } } }),
            alerting: false,
          });
          assert.ok(["pass", "skip"].includes(d.status));
        },
      ),
      { numRuns: 30 },
    );
  });

  it("CLI audit never outputs NaN% across arbitrary SHIP_GATE.md checkbox mixes (including all-SKIP)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "shipcheck-fuzz-audit-"));
    try {
      const lineArb = fc.constantFrom(
        "- [x] Checked item",
        "- [X] Uppercase checked item",
        "- [ ] Unchecked item",
        "- [ ] Skipped item SKIP: not applicable",
        "## Section",
        "",
      );
      fc.assert(
        fc.property(fc.array(lineArb, { minLength: 1, maxLength: 12 }), (lines) => {
          const dir = mkdtempSync(join(tmp, "case-"));
          try {
            writeFileSync(join(dir, "SHIP_GATE.md"), lines.join("\n"));
            const { stdout, exitCode } = runCli(["audit"], dir);
            assert.ok(!stdout.includes("NaN"), `Unexpected NaN in audit output:\n${stdout}`);
            const hasUnchecked = lines.includes("- [ ] Unchecked item");
            assert.equal(exitCode, hasUnchecked ? 1 : 0);
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
        }),
        { numRuns: 20 },
      );

      // Specifically verify all-SKIP SHIP_GATE.md
      const allSkipDir = join(tmp, "all-skip");
      mkdirSync(allSkipDir, { recursive: true });
      writeFileSync(join(allSkipDir, "SHIP_GATE.md"), "- [ ] A SKIP: n/a\n- [ ] B SKIP: n/a\n");
      const allSkipRes = runCli(["audit"], allSkipDir);
      assert.equal(allSkipRes.exitCode, 0);
      assert.ok(allSkipRes.stdout.includes("100%"));
      assert.ok(!allSkipRes.stdout.includes("NaN"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("CLI unknown commands emit valid structured JSON when SHIPCHECK_JSON=1", () => {
    const known = new Set([
      "init", "audit", "dogfood", "front-door", "pack", "secrets",
      "manifest", "security-docs", "ci", "deps", "--version", "-V", "help", "--help", "-h",
    ]);
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9_-]{3,20}$/).filter((s) => !known.has(s)),
        (cmd) => {
          const { stderr, exitCode } = runCli([cmd], process.cwd(), { SHIPCHECK_JSON: "1" });
          assert.notEqual(exitCode, 0);
          const parsed = JSON.parse(stderr.trim());
          assert.equal(parsed.code, "INPUT_UNKNOWN_COMMAND");
          assert.ok(parsed.message.includes(cmd));
        },
      ),
      { numRuns: 10 },
    );
  });
});
