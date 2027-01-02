import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  evaluateDogfoodGate, fetchEnforcementMode, fetchDogfoodIndex, fetchDogfoodInputs,
  parseGitHubRepoSlug, isValidGitRef, buildDogfoodRawUrl, parseEnforcementPolicy, MAX_POLICY_BYTES,
  isWithinDir, workspaceGlobs, expandWorkspaceGlob, runPublishGate, discoverPublishablePackages,
  DEFAULT_NPM_REGISTRY, buildSanitizedChildEnv, defaultPackRunner,
  scanTextForSecrets, defaultSecretFileReader, runSecretsGate,
  checkEngines, checkLockfile, checkVersionTag, runManifestGate,
  checkSecurityMd, checkThreatModel, runSecurityDocsGate,
  checkProvenanceConfig, checkProvenancePublished, checkDependencyScan, runCiGate,
  countAtOrAbove, defaultAuditRunner, isValidGitHubSegment, parseGitRemote, defaultAlertsChecker, runDepsGate,
} from "../bin/shipcheck.mjs";

const BIN = join(import.meta.dirname, "..", "bin", "shipcheck.mjs");

function run(args, cwd, env = {}) {
  try {
    const stdout = execFileSync("node", [BIN, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...env },
      timeout: 10_000,
    });
    return { stdout, exitCode: 0 };
  } catch (err) {
    return {
      stdout: err.stdout || "",
      stderr: err.stderr || "",
      exitCode: err.status,
    };
  }
}

// Live tests hit dogfood-lab and assert a *fresh* (<=30d) passing record — an
// external, time-sensitive dependency that must not gate CI or a release. Opt in
// with SHIPCHECK_LIVE=1 to run them (e.g. a nightly job).
const SKIP_LIVE = process.env.SHIPCHECK_LIVE
  ? false
  : "live: needs a fresh dogfood-lab record — opt in with SHIPCHECK_LIVE=1";

// --- help ---

describe("help command", () => {
  it("prints usage info and exits 0", () => {
    const { stdout, exitCode } = run(["help"], process.cwd());
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("shipcheck"));
    assert.ok(stdout.includes("init"));
    assert.ok(stdout.includes("audit"));
  });

  it("--help alias works", () => {
    const { stdout, exitCode } = run(["--help"], process.cwd());
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("shipcheck"));
  });

  it("-h alias works", () => {
    const { exitCode } = run(["-h"], process.cwd());
    assert.equal(exitCode, 0);
  });

  it("no args defaults to help", () => {
    const { stdout, exitCode } = run([], process.cwd());
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("shipcheck"));
  });
});

// --- unknown command ---

describe("unknown command", () => {
  it("exits non-zero with error", () => {
    const { exitCode, stderr } = run(["bogus"], process.cwd());
    assert.notEqual(exitCode, 0);
    assert.ok(stderr.includes("Unknown command") || stderr.includes("bogus"));
  });

  it("emits structured JSON when SHIPCHECK_JSON is set", () => {
    const { exitCode, stderr } = run(["bogus"], process.cwd(), {
      SHIPCHECK_JSON: "1",
    });
    assert.notEqual(exitCode, 0);
    const parsed = JSON.parse(stderr.trim());
    assert.equal(parsed.code, "INPUT_UNKNOWN_COMMAND");
    assert.ok(parsed.message.includes("bogus"));
    assert.ok(parsed.hint);
  });
});

// --- init ---

describe("init command", () => {
  let tmp;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "shipcheck-test-"));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("creates SHIP_GATE.md, SECURITY.md, CHANGELOG.md, SCORECARD.md", () => {
    // Provide a minimal package.json so detectTypes finds npm
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "test" }));

    const { exitCode } = run(["init"], tmp);
    assert.equal(exitCode, 0);

    for (const file of ["SHIP_GATE.md", "SECURITY.md", "CHANGELOG.md", "SCORECARD.md"]) {
      assert.ok(existsSync(join(tmp, file)), `Expected ${file} to exist`);
    }
  });

  it("skips SECURITY.md and CHANGELOG.md if they already exist", () => {
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "test" }));
    writeFileSync(join(tmp, "SECURITY.md"), "existing");
    writeFileSync(join(tmp, "CHANGELOG.md"), "existing");

    const { stdout, exitCode } = run(["init"], tmp);
    assert.equal(exitCode, 0);

    // Original content preserved
    assert.equal(readFileSync(join(tmp, "SECURITY.md"), "utf8"), "existing");
    assert.equal(readFileSync(join(tmp, "CHANGELOG.md"), "utf8"), "existing");
    assert.ok(stdout.includes("skip"));
  });

  it("always overwrites SHIP_GATE.md and SCORECARD.md", () => {
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "test" }));
    writeFileSync(join(tmp, "SHIP_GATE.md"), "old");
    writeFileSync(join(tmp, "SCORECARD.md"), "old");

    run(["init"], tmp);

    assert.notEqual(readFileSync(join(tmp, "SHIP_GATE.md"), "utf8"), "old");
    assert.notEqual(readFileSync(join(tmp, "SCORECARD.md"), "utf8"), "old");
  });
});

// --- detectTypes (tested via init output) ---

describe("detectTypes via init", () => {
  let tmp;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "shipcheck-detect-"));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("detects npm tag from package.json", () => {
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "x" }));
    const { stdout } = run(["init"], tmp);
    assert.ok(stdout.includes("[npm]"));
    assert.ok(stdout.includes("[all]"));
  });

  it("detects mcp tag from keywords", () => {
    writeFileSync(
      join(tmp, "package.json"),
      JSON.stringify({ name: "x", keywords: ["mcp"] })
    );
    const { stdout } = run(["init"], tmp);
    assert.ok(stdout.includes("[mcp]"));
  });

  it("detects mcp tag from description", () => {
    writeFileSync(
      join(tmp, "package.json"),
      JSON.stringify({ name: "x", description: "An MCP server" })
    );
    const { stdout } = run(["init"], tmp);
    assert.ok(stdout.includes("[mcp]"));
  });

  it("detects cli tag from bin field", () => {
    writeFileSync(
      join(tmp, "package.json"),
      JSON.stringify({ name: "x", bin: { foo: "foo.js" } })
    );
    const { stdout } = run(["init"], tmp);
    assert.ok(stdout.includes("[cli]"));
  });

  it("detects pypi tag from pyproject.toml", () => {
    writeFileSync(join(tmp, "pyproject.toml"), "[project]\nname='x'");
    const { stdout } = run(["init"], tmp);
    assert.ok(stdout.includes("[pypi]"));
  });

  it("detects container tag from Dockerfile", () => {
    writeFileSync(join(tmp, "Dockerfile"), "FROM node:22");
    const { stdout } = run(["init"], tmp);
    assert.ok(stdout.includes("[container]"));
  });

  it("detects vsix tag from .vscodeignore", () => {
    writeFileSync(join(tmp, ".vscodeignore"), "");
    const { stdout } = run(["init"], tmp);
    assert.ok(stdout.includes("[vsix]"));
  });

  it("detects vsix tag from engines.vscode", () => {
    writeFileSync(
      join(tmp, "package.json"),
      JSON.stringify({ name: "x", engines: { vscode: "^1.80.0" } })
    );
    const { stdout } = run(["init"], tmp);
    assert.ok(stdout.includes("[vsix]"));
  });

  it("detects desktop tag from tauri.conf.json", () => {
    writeFileSync(join(tmp, "tauri.conf.json"), "{}");
    const { stdout } = run(["init"], tmp);
    assert.ok(stdout.includes("[desktop]"));
  });

  it("returns only [all] for bare directory", () => {
    const { stdout } = run(["init"], tmp);
    assert.ok(stdout.includes("[all]"));
    assert.ok(!stdout.includes("[npm]"));
    assert.ok(!stdout.includes("[mcp]"));
  });
});

// --- audit ---

describe("audit command", () => {
  let tmp;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "shipcheck-audit-"));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("exits 0 when all items are checked", () => {
    writeFileSync(
      join(tmp, "SHIP_GATE.md"),
      "# Gate\n- [x] Item A\n- [x] Item B\n- [ ] Item C SKIP: not applicable\n"
    );
    const { exitCode, stdout } = run(["audit"], tmp);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("100%"));
    assert.ok(stdout.includes("Ship it"));
  });

  it("exits 1 when gaps remain", () => {
    writeFileSync(
      join(tmp, "SHIP_GATE.md"),
      "# Gate\n- [x] Item A\n- [ ] Item B is missing\n"
    );
    const { exitCode, stdout } = run(["audit"], tmp);
    assert.equal(exitCode, 1);
    assert.ok(stdout.includes("50%"));
    assert.ok(stdout.includes("Item B"));
  });

  it("counts skipped items correctly", () => {
    writeFileSync(
      join(tmp, "SHIP_GATE.md"),
      "- [x] A\n- [ ] B SKIP: reason\n- [ ] C SKIP: reason\n- [ ] D\n"
    );
    const { exitCode, stdout } = run(["audit"], tmp);
    assert.equal(exitCode, 1);
    // 1 checked, 1 unchecked, 2 skipped → pass rate = 1/(1+1) = 50%
    assert.ok(stdout.includes("50%"));
    assert.ok(stdout.includes("Skipped"));
  });

  it("fails with structured error when SHIP_GATE.md missing", () => {
    const { exitCode, stderr } = run(["audit"], tmp);
    assert.notEqual(exitCode, 0);
    assert.ok(stderr.includes("SHIP_GATE.md") || stderr.includes("STATE_MISSING_GATE"));
  });

  it("handles uppercase [X] as checked", () => {
    writeFileSync(
      join(tmp, "SHIP_GATE.md"),
      "- [X] Item A\n- [X] Item B\n"
    );
    const { exitCode } = run(["audit"], tmp);
    assert.equal(exitCode, 0);
  });
});

// --- Gate F: dogfood (evaluateDogfoodGate unit tests) ---

describe("evaluateDogfoodGate", () => {
  const freshDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(); // 2 days ago
  const staleDate = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString(); // 60 days ago

  const goodIndex = {
    "mcp-tool-shop-org/shipcheck": {
      "cli": {
        run_id: "shipcheck-123-1",
        verified: "pass",
        verification_status: "accepted",
        finished_at: freshDate,
        path: "records/mcp-tool-shop-org/shipcheck/2026/03/19/run-shipcheck-123-1.json"
      }
    }
  };

  it("passes on fresh accepted/pass record", () => {
    const result = evaluateDogfoodGate(goodIndex, "mcp-tool-shop-org/shipcheck", "cli", 30);
    assert.equal(result.pass, true);
    assert.equal(result.run_id, "shipcheck-123-1");
    assert.ok(result.ageDays <= 2);
  });

  it("fails on missing repo", () => {
    const result = evaluateDogfoodGate(goodIndex, "mcp-tool-shop-org/unknown", "cli", 30);
    assert.equal(result.pass, false);
    assert.equal(result.reason, "DOGFOOD_NO_RECORD");
  });

  it("fails on missing surface", () => {
    const result = evaluateDogfoodGate(goodIndex, "mcp-tool-shop-org/shipcheck", "desktop", 30);
    assert.equal(result.pass, false);
    assert.equal(result.reason, "DOGFOOD_NO_SURFACE");
    assert.ok(result.detail.includes("cli"));
  });

  it("fails on rejected verification", () => {
    const index = {
      "org/repo": {
        "cli": { run_id: "r-1", verified: "pass", verification_status: "rejected", finished_at: freshDate }
      }
    };
    const result = evaluateDogfoodGate(index, "org/repo", "cli", 30);
    assert.equal(result.pass, false);
    assert.equal(result.reason, "DOGFOOD_REJECTED");
  });

  it("fails on non-pass verdict", () => {
    const index = {
      "org/repo": {
        "cli": { run_id: "r-1", verified: "fail", verification_status: "accepted", finished_at: freshDate }
      }
    };
    const result = evaluateDogfoodGate(index, "org/repo", "cli", 30);
    assert.equal(result.pass, false);
    assert.equal(result.reason, "DOGFOOD_VERDICT_FAIL");
    assert.ok(result.detail.includes("fail"));
  });

  it("fails on stale record", () => {
    const index = {
      "org/repo": {
        "cli": { run_id: "r-1", verified: "pass", verification_status: "accepted", finished_at: staleDate }
      }
    };
    const result = evaluateDogfoodGate(index, "org/repo", "cli", 30);
    assert.equal(result.pass, false);
    assert.equal(result.reason, "DOGFOOD_STALE");
    assert.ok(result.detail.includes("60"));
  });

  it("respects custom freshness window", () => {
    const index = {
      "org/repo": {
        "cli": { run_id: "r-1", verified: "pass", verification_status: "accepted", finished_at: staleDate }
      }
    };
    // 90-day window should accept a 60-day-old record
    const result = evaluateDogfoodGate(index, "org/repo", "cli", 90);
    assert.equal(result.pass, true);
  });
});

// --- Gate F: dogfood CLI ---

describe("dogfood command (CLI)", () => {
  it("fails with missing --repo", () => {
    const { exitCode, stderr } = run(["dogfood", "--surface", "cli"], process.cwd());
    assert.notEqual(exitCode, 0);
    assert.ok(stderr.includes("INPUT_MISSING_REPO") || stderr.includes("--repo"));
  });

  it("fails with missing --surface", () => {
    const { exitCode, stderr } = run(["dogfood", "--repo", "org/repo"], process.cwd());
    assert.notEqual(exitCode, 0);
    assert.ok(stderr.includes("INPUT_MISSING_SURFACE") || stderr.includes("--surface"));
  });

  it("passes for a known good repo+surface (live)", { skip: SKIP_LIVE }, () => {
    const { exitCode, stdout } = run(
      ["dogfood", "--repo", "mcp-tool-shop-org/shipcheck", "--surface", "cli"],
      process.cwd()
    );
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("Gate F"));
    assert.ok(stdout.includes("passed"));
  });

  it("fails for a repo with no record (live)", () => {
    const { exitCode, stdout } = run(
      ["dogfood", "--repo", "mcp-tool-shop-org/nonexistent", "--surface", "cli"],
      process.cwd()
    );
    assert.equal(exitCode, 1);
    assert.ok(stdout.includes("failed"));
  });
});

// --- Gate F: enforcement mode ---

describe("fetchEnforcementMode", () => {
  it("returns required for a repo with enforcement: required (live)", async () => {
    const result = await fetchEnforcementMode(
      "dogfood-lab/testing-os", "main", "mcp-tool-shop-org/shipcheck"
    );
    assert.equal(result.mode, "required");
    assert.equal(result.reason, null);
    assert.equal(result.review_after, null);
  });

  it("returns required when policy file does not exist (live)", async () => {
    const result = await fetchEnforcementMode(
      "dogfood-lab/testing-os", "main", "mcp-tool-shop-org/nonexistent-repo-xyz"
    );
    assert.equal(result.mode, "required");
  });

  it("rejects URL traversal in repo, dogfoodRepo, and dogfoodRef without calling fetch", async () => {
    let called = false;
    const mockFetch = async () => {
      called = true;
      return { ok: true, text: async () => "enforcement:\n  mode: exempt\n" };
    };

    await assert.rejects(
      fetchEnforcementMode("dogfood-lab/testing-os", "main", "../../../attacker/evil/main/exempt", { fetchImpl: mockFetch }),
      /Invalid repository slug/
    );
    await assert.rejects(
      fetchEnforcementMode("dogfood-lab/testing-os", "main", "org/repo?foo=bar#baz", { fetchImpl: mockFetch }),
      /Invalid repository slug/
    );
    await assert.rejects(
      fetchEnforcementMode("../attacker/evil", "main", "mcp-tool-shop-org/shipcheck", { fetchImpl: mockFetch }),
      /Invalid dogfood repository slug/
    );
    await assert.rejects(
      fetchEnforcementMode("dogfood-lab/testing-os", "../../attacker/evil/main", "mcp-tool-shop-org/shipcheck", { fetchImpl: mockFetch }),
      /Invalid dogfood git ref/
    );
    await assert.rejects(
      fetchDogfoodIndex("../attacker/evil", "main", { fetchImpl: mockFetch }),
      /Invalid dogfood repository slug/
    );
    await assert.rejects(
      fetchDogfoodIndex("dogfood-lab/testing-os", "main/../evil", { fetchImpl: mockFetch }),
      /Invalid dogfood git ref/
    );
    assert.equal(called, false);
  });

  it("fetches and parses valid enforcement policies and handles 404 via fetchImpl", async () => {
    const seenUrls = [];
    const mockFetch = async (url) => {
      seenUrls.push(url);
      if (url.endsWith("exempt-repo.yaml")) {
        return {
          ok: true,
          headers: new Headers({ "content-length": "80" }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("enforcement:\n  mode: exempt\n  reason: library only\n  review_after: 2027-06-01\n"));
              controller.close();
            },
          }),
        };
      }
      return { ok: false, status: 404 };
    };

    const exempt = await fetchEnforcementMode("dogfood-lab/testing-os", "release/v1.0", "mcp-tool-shop-org/exempt-repo", { fetchImpl: mockFetch });
    assert.deepEqual(exempt, { mode: "exempt", reason: "library only", review_after: "2027-06-01" });
    assert.equal(
      seenUrls[0],
      "https://raw.githubusercontent.com/dogfood-lab/testing-os/release/v1.0/policies/repos/mcp-tool-shop-org/exempt-repo.yaml"
    );

    const missing = await fetchEnforcementMode("dogfood-lab/testing-os", "main", "mcp-tool-shop-org/missing", { fetchImpl: mockFetch });
    assert.deepEqual(missing, { mode: "required", reason: null, review_after: null });
  });

  it("rejects oversized policy responses via Content-Length, ReadableStream, and text fallback", async () => {
    const oversizedHeaderFetch = async () => ({
      ok: true,
      headers: new Headers({ "content-length": String(MAX_POLICY_BYTES + 1) }),
      text: async () => "enforcement:\n  mode: exempt\n",
    });
    await assert.rejects(
      fetchEnforcementMode("dogfood-lab/testing-os", "main", "mcp-tool-shop-org/shipcheck", { fetchImpl: oversizedHeaderFetch }),
      /exceeds maximum size/
    );

    const oversizedStreamFetch = async () => ({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(MAX_POLICY_BYTES + 16));
          controller.close();
        },
      }),
    });
    await assert.rejects(
      fetchEnforcementMode("dogfood-lab/testing-os", "main", "mcp-tool-shop-org/shipcheck", { fetchImpl: oversizedStreamFetch }),
      /exceeds maximum size/
    );

    const oversizedTextFetch = async () => ({
      ok: true,
      text: async () => "a".repeat(MAX_POLICY_BYTES + 1),
    });
    await assert.rejects(
      fetchEnforcementMode("dogfood-lab/testing-os", "main", "mcp-tool-shop-org/shipcheck", { fetchImpl: oversizedTextFetch }),
      /exceeds maximum size/
    );
  });

  it("fetchDogfoodIndex returns index on 200 and error object on non-OK", async () => {
    const okRes = await fetchDogfoodIndex("dogfood-lab/testing-os", "main", {
      fetchImpl: async (url) => {
        assert.equal(url, "https://raw.githubusercontent.com/dogfood-lab/testing-os/main/indexes/latest-by-repo.json");
        return { ok: true, json: async () => ({ "org/repo": {} }) };
      },
    });
    assert.deepEqual(okRes, { ok: true, index: { "org/repo": {} } });

    const failRes = await fetchDogfoodIndex("dogfood-lab/testing-os", "main", {
      fetchImpl: async () => ({ ok: false, status: 500 }),
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.error, "DOGFOOD_INDEX_FETCH_FAILED");
  });
});

describe("fetchDogfoodInputs concurrent fetching [f8fb6034]", () => {
  it("starts policy and index fetches concurrently before either settles", async () => {
    const started = [];
    let releaseBoth;
    const bothStarted = new Promise((resolve) => { releaseBoth = resolve; });
    const receivedSignals = new Map();

    const mockFetch = async (url, options) => {
      started.push(url);
      receivedSignals.set(url, options?.signal);
      if (started.length === 2) {
        releaseBoth();
      }
      await bothStarted;
      if (url.endsWith(".yaml")) {
        return { ok: false, status: 404 };
      }
      return { ok: true, json: async () => ({ "mcp-tool-shop-org/shipcheck": {} }) };
    };

    const result = await fetchDogfoodInputs(
      "dogfood-lab/testing-os",
      "main",
      "mcp-tool-shop-org/shipcheck",
      { fetchImpl: mockFetch }
    );

    assert.equal(started.length, 2);
    assert.equal(result.ok, true);
    assert.deepEqual(result.enforcement, { mode: "required", reason: null, review_after: null });
    assert.deepEqual(result.indexResult, { ok: true, index: { "mcp-tool-shop-org/shipcheck": {} } });
    const indexUrl = started.find((u) => u.endsWith("indexes/latest-by-repo.json"));
    assert.ok(indexUrl);
    assert.equal(receivedSignals.get(indexUrl)?.aborted, false);
  });

  it("aborts in-flight index fetch and returns clean exempt result without waiting for index", async () => {
    let indexSignal = null;
    const mockFetch = async (url, options) => {
      if (url.endsWith("indexes/latest-by-repo.json")) {
        indexSignal = options?.signal;
        return new Promise((_, reject) => {
          options?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          }, { once: true });
        });
      }
      return {
        ok: true,
        text: async () => "enforcement:\n  mode: exempt\n  reason: docs only\n",
      };
    };

    const result = await fetchDogfoodInputs(
      "dogfood-lab/testing-os",
      "main",
      "mcp-tool-shop-org/docs-only",
      { fetchImpl: mockFetch }
    );

    assert.equal(result.ok, true);
    assert.deepEqual(result.enforcement, { mode: "exempt", reason: "docs only", review_after: null });
    assert.equal(result.indexResult, null);
    assert.equal(indexSignal?.aborted, true);
  });

  it("returns exempt cleanly even if the concurrent index fetch rejects", async () => {
    let releasePolicy;
    const policyGate = new Promise((resolve) => { releasePolicy = resolve; });

    const mockFetch = async (url) => {
      if (url.endsWith("indexes/latest-by-repo.json")) {
        releasePolicy();
        throw new Error("network reset");
      }
      await policyGate;
      return {
        ok: true,
        text: async () => "enforcement:\n  mode: exempt\n",
      };
    };

    const result = await fetchDogfoodInputs(
      "dogfood-lab/testing-os",
      "main",
      "mcp-tool-shop-org/docs-only",
      { fetchImpl: mockFetch }
    );

    assert.equal(result.ok, true);
    assert.equal(result.enforcement.mode, "exempt");
    assert.equal(result.indexResult, null);
  });

  it("aborts in-flight index fetch and reports policy stage on policy failure", async () => {
    let indexSignal = null;
    const mockFetch = async (url, options) => {
      if (url.endsWith("indexes/latest-by-repo.json")) {
        indexSignal = options?.signal;
        return new Promise((_, reject) => {
          options?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          }, { once: true });
        });
      }
      return {
        ok: true,
        headers: new Headers({ "content-length": String(MAX_POLICY_BYTES + 1) }),
        text: async () => "enforcement:\n  mode: exempt\n",
      };
    };

    const result = await fetchDogfoodInputs(
      "dogfood-lab/testing-os",
      "main",
      "mcp-tool-shop-org/shipcheck",
      { fetchImpl: mockFetch }
    );

    assert.equal(result.ok, false);
    assert.equal(result.stage, "policy");
    assert.match(result.error.message, /exceeds maximum size/);
    assert.equal(indexSignal?.aborted, true);
  });

  it("reports index stage rejection and non-OK index responses for non-exempt repos", async () => {
    const rejected = await fetchDogfoodInputs(
      "dogfood-lab/testing-os",
      "main",
      "mcp-tool-shop-org/shipcheck",
      {
        fetchImpl: async (url) => {
          if (url.endsWith("indexes/latest-by-repo.json")) {
            throw new Error("socket hang up");
          }
          return { ok: false, status: 404 };
        },
      }
    );
    assert.equal(rejected.ok, false);
    assert.equal(rejected.stage, "index");
    assert.match(rejected.error.message, /socket hang up/);

    const httpError = await fetchDogfoodInputs(
      "dogfood-lab/testing-os",
      "main",
      "mcp-tool-shop-org/shipcheck",
      {
        fetchImpl: async (url) => {
          if (url.endsWith("indexes/latest-by-repo.json")) {
            return { ok: false, status: 503 };
          }
          return { ok: true, text: async () => "enforcement:\n  mode: warn-only\n" };
        },
      }
    );
    assert.equal(httpError.ok, true);
    assert.equal(httpError.enforcement.mode, "warn-only");
    assert.equal(httpError.indexResult.ok, false);
    assert.equal(httpError.indexResult.error, "DOGFOOD_INDEX_FETCH_FAILED");
  });

  it("rejects invalid slugs and refs before launching either fetch", async () => {
    let called = false;
    const mockFetch = async () => {
      called = true;
      throw new Error("should not be called");
    };

    const badRepo = await fetchDogfoodInputs("dogfood-lab/testing-os", "main", "../bad/slug", { fetchImpl: mockFetch });
    assert.equal(badRepo.ok, false);
    assert.equal(badRepo.stage, "policy");
    assert.match(badRepo.error.message, /Invalid repository slug/);

    const badDogfoodRepo = await fetchDogfoodInputs("../bad/repo", "main", "org/repo", { fetchImpl: mockFetch });
    assert.equal(badDogfoodRepo.ok, false);
    assert.equal(badDogfoodRepo.stage, "policy");
    assert.match(badDogfoodRepo.error.message, /Invalid dogfood repository slug/);

    const badRef = await fetchDogfoodInputs("dogfood-lab/testing-os", "main/../evil", "org/repo", { fetchImpl: mockFetch });
    assert.equal(badRef.ok, false);
    assert.equal(badRef.stage, "policy");
    assert.match(badRef.error.message, /Invalid dogfood git ref/);

    assert.equal(called, false);
  });

  it("forwards signal option only when supplied to fetchEnforcementMode and fetchDogfoodIndex", async () => {
    const calls = [];
    const mockFetch = async (url, ...rest) => {
      calls.push({ url, argCount: rest.length, signal: rest[0]?.signal });
      if (url.endsWith("indexes/latest-by-repo.json")) {
        return { ok: true, json: async () => ({}) };
      }
      return { ok: false, status: 404 };
    };

    const controller = new AbortController();
    await fetchEnforcementMode("dogfood-lab/testing-os", "main", "org/repo", { fetchImpl: mockFetch });
    await fetchEnforcementMode("dogfood-lab/testing-os", "main", "org/repo", { fetchImpl: mockFetch, signal: controller.signal });
    await fetchDogfoodIndex("dogfood-lab/testing-os", "main", { fetchImpl: mockFetch });
    await fetchDogfoodIndex("dogfood-lab/testing-os", "main", { fetchImpl: mockFetch, signal: controller.signal });

    assert.equal(calls[0].argCount, 0);
    assert.equal(calls[1].argCount, 1);
    assert.equal(calls[1].signal, controller.signal);
    assert.equal(calls[2].argCount, 0);
    assert.equal(calls[3].argCount, 1);
    assert.equal(calls[3].signal, controller.signal);
  });
});

describe("dogfood URL validation and linear policy parser [43599e9e]", () => {
  it("parseGitHubRepoSlug accepts valid owner/repo and rejects traversal or malformed slugs", () => {
    assert.deepEqual(parseGitHubRepoSlug("mcp-tool-shop-org/shipcheck"), { owner: "mcp-tool-shop-org", repo: "shipcheck" });
    assert.deepEqual(parseGitHubRepoSlug("org_1/my.repo-2"), { owner: "org_1", repo: "my.repo-2" });
    for (const bad of ["", null, "only-one", "a/b/c", "../repo", "org/..", "./repo", "org/.", "org/repo?x=1", "org/repo#h", "org/repo%2f.."]) {
      assert.equal(parseGitHubRepoSlug(bad), null, `expected null for ${String(bad)}`);
    }
  });

  it("isValidGitRef accepts normal branches/tags/SHAs and rejects traversal or control chars", () => {
    for (const good of ["main", "v1.2.3", "release/v1.0", "a1b2c3d4e5f6"]) {
      assert.equal(isValidGitRef(good), true, `expected valid ref for ${good}`);
    }
    for (const bad of ["", null, ".", "..", "main/../evil", "main/./evil", "/main", "main/", "main//sub", "main.lock", "main?a=1", "main#x", "main%2f..", "a".repeat(257)]) {
      assert.equal(isValidGitRef(bad), false, `expected invalid ref for ${String(bad)}`);
    }
  });

  it("buildDogfoodRawUrl blocks relative path traversal outside dogfood repo", () => {
    assert.equal(
      buildDogfoodRawUrl("dogfood-lab/testing-os", "main", "policies/repos/org/repo.yaml"),
      "https://raw.githubusercontent.com/dogfood-lab/testing-os/main/policies/repos/org/repo.yaml"
    );
    assert.throws(
      () => buildDogfoodRawUrl("dogfood-lab/testing-os", "main", "../../../attacker/evil/main/exempt.yaml"),
      /Refused dogfood URL outside/
    );
  });

  it("parseEnforcementPolicy parses modes, ignores comments/sibling blocks, and rejects unknown modes", () => {
    assert.deepEqual(parseEnforcementPolicy(""), { mode: "required", reason: null, review_after: null });
    assert.deepEqual(parseEnforcementPolicy(null), { mode: "required", reason: null, review_after: null });

    const yaml = [
      "# enforcement:",
      "repo: org/repo",
      "enforcement: # active",
      "  mode: warn-only",
      "  reason: migrating to v2",
      "  review_after: 2027-03-01",
      "other:",
      "  mode: exempt",
      "  reason: should be ignored",
    ].join("\r\n");
    assert.deepEqual(parseEnforcementPolicy(yaml), {
      mode: "warn-only",
      reason: "migrating to v2",
      review_after: "2027-03-01",
    });

    const nullFields = "enforcement:\n  mode: unknown-mode\n  reason: null\n  review_after: null\n";
    assert.deepEqual(parseEnforcementPolicy(nullFields), {
      mode: "required",
      reason: null,
      review_after: null,
    });

    assert.throws(() => parseEnforcementPolicy("x".repeat(MAX_POLICY_BYTES + 1)), /exceeds maximum size/);
  });

  it("parseEnforcementPolicy runs in linear time on repeated enforcement headers (anti-ReDoS)", () => {
    const repeated = "enforcement:\n".repeat(4000);
    const start = performance.now();
    const res = parseEnforcementPolicy(repeated);
    const elapsedMs = performance.now() - start;
    assert.deepEqual(res, { mode: "required", reason: null, review_after: null });
    assert.ok(elapsedMs < 200, `expected linear parse (<200ms), took ${elapsedMs.toFixed(1)}ms`);
  });

  it("CLI rejects traversal in --repo, --dogfood-repo, and --dogfood-ref before network calls", () => {
    const badRepo = run(["dogfood", "--repo", "../../../attacker/evil/main/exempt", "--surface", "cli"], process.cwd());
    assert.equal(badRepo.exitCode, 1);
    assert.ok(badRepo.stderr.includes("INPUT_INVALID_REPO"));

    const badDogfoodRepo = run(["dogfood", "--repo", "org/repo", "--surface", "cli", "--dogfood-repo", "../attacker/evil"], process.cwd());
    assert.equal(badDogfoodRepo.exitCode, 1);
    assert.ok(badDogfoodRepo.stderr.includes("INPUT_INVALID_DOGFOOD_REPO"));

    const badDogfoodRef = run(["dogfood", "--repo", "org/repo", "--surface", "cli", "--dogfood-ref", "../../attacker/evil/main"], process.cwd());
    assert.equal(badDogfoodRef.exitCode, 1);
    assert.ok(badDogfoodRef.stderr.includes("INPUT_INVALID_DOGFOOD_REF"));
  });
});

describe("dogfood enforcement CLI", () => {
  it("passes with required mode for a known good repo (live)", { skip: SKIP_LIVE }, () => {
    const { exitCode, stdout } = run(
      ["dogfood", "--repo", "mcp-tool-shop-org/shipcheck", "--surface", "cli"],
      process.cwd()
    );
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("Gate F"));
    assert.ok(stdout.includes("passed"));
  });

  it("fails with required mode for a missing repo (live)", () => {
    const { exitCode, stdout } = run(
      ["dogfood", "--repo", "mcp-tool-shop-org/nonexistent", "--surface", "cli"],
      process.cwd()
    );
    assert.equal(exitCode, 1);
    assert.ok(stdout.includes("failed"));
  });
});

// --- pack (Gate H: publish surface) ---

describe("pack command (Gate H)", () => {
  let tmp;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "shipcheck-pack-")); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  // Build a workspace package on disk. `disk` lists files to actually create.
  function makePkg(rel, pj, disk = []) {
    const dir = join(tmp, rel);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify(pj, null, 2));
    for (const f of disk) writeFileSync(join(dir, f), `${f} content`);
    return dir;
  }
  function rootWorkspaces(globs) {
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "root", private: true, workspaces: globs }));
  }

  it("bounds both pack gates and preserves ordered failures", async () => {
    rootWorkspaces(["packages/*"]);
    for (let i = 0; i < 8; i++) {
      makePkg("packages/p" + i, { name: "p" + i, version: "1.0.0", license: "MIT" });
    }
    for (const gate of [runPublishGate, runSecretsGate]) {
      for (const concurrency of [1, 2]) {
        let active = 0, peak = 0, calls = 0;
        const runner = async () => {
          const index = calls++;
          peak = Math.max(++active, peak);
          if (index % 2 === 0) await new Promise(resolve => setImmediate(resolve));
          active--;
          if (index <= 1) throw new Error("unavailable");
          return ["README.md", "LICENSE"];
        };
        const result = await gate({ root: tmp, concurrency, packRunner: runner, listFiles: runner, readFile: () => "ok" });
        assert.equal(result.status, "fail");
        assert.equal(calls, 8);
        assert.equal(peak, concurrency);
        assert.deepEqual((result.errors ?? result.findings).map(f => f.name), ["p0", "p1"]);
        console.log("PROOF", gate.name, "calls", calls, "peak", peak);
      }
    }
    await assert.rejects(defaultPackRunner(tmp, { runner: async () => { throw new Error("diagnostic"); } }), /valid file list/);
  });

  it("passes when every publishable package tarball has README + LICENSE", async () => {
    makePkg("packages/a", { name: "@x/a", version: "1.0.0", license: "MIT", files: ["README.md", "LICENSE"] }, ["README.md", "LICENSE"]);
    rootWorkspaces(["packages/*"]);
    const packRunner = () => ["package/package.json", "package/README.md", "package/LICENSE"];
    const result = await runPublishGate({ root: tmp, packRunner });
    assert.equal(result.status, "pass");
    assert.equal(result.checked, 1);
    assert.equal(result.findings.length, 0);
  });

  it("FAILS a package whose tarball is missing the README (the storyboard-os defect)", async () => {
    makePkg("packages/a", { name: "@x/a", version: "1.0.0", license: "MIT", files: ["README.md", "LICENSE"] }, ["LICENSE"]);
    rootWorkspaces(["packages/*"]);
    const packRunner = () => ["package/package.json", "package/LICENSE"];
    const result = await runPublishGate({ root: tmp, packRunner });
    assert.equal(result.status, "fail");
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].name, "@x/a");
    assert.ok(result.findings[0].issues.some((i) => /tarball contains no README/i.test(i)));
    assert.ok(result.findings[0].issues.some((i) => /files\[\] promises "README\.md"/.test(i)));
  });

  it("FAILS a package whose tarball is missing the LICENSE (all six storyboard-os packages)", async () => {
    makePkg("packages/a", { name: "@x/a", version: "1.0.0", license: "MIT", files: ["README.md", "LICENSE"] }, ["README.md"]);
    rootWorkspaces(["packages/*"]);
    const packRunner = () => ["package/README.md"];
    const result = await runPublishGate({ root: tmp, packRunner });
    assert.equal(result.status, "fail");
    assert.ok(result.findings[0].issues.some((i) => /tarball contains no LICENSE/i.test(i)));
  });

  it("FAILS a package with no license field", async () => {
    makePkg("packages/a", { name: "@x/a", version: "1.0.0", files: ["README.md", "LICENSE"] }, ["README.md", "LICENSE"]);
    rootWorkspaces(["packages/*"]);
    const result = await runPublishGate({ root: tmp, packRunner: () => ["package/README.md", "package/LICENSE"] });
    assert.equal(result.status, "fail");
    assert.ok(result.findings[0].issues.some((i) => /no `license` field/.test(i)));
  });

  it("excludes private packages; skips when nothing is publishable", async () => {
    makePkg("packages/priv", { name: "@x/priv", version: "1.0.0", private: true }, []);
    rootWorkspaces(["packages/*"]);
    const result = await runPublishGate({ root: tmp, packRunner: () => [] });
    assert.equal(result.status, "skip");
    assert.equal(result.checked, 0);
  });

  it("discoverPublishablePackages reads pnpm-workspace.yaml and excludes private", () => {
    makePkg("packages/pub", { name: "@x/pub", version: "1.0.0", license: "MIT" }, []);
    makePkg("packages/priv", { name: "@x/priv", version: "1.0.0", private: true }, []);
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "root", private: true }));
    writeFileSync(join(tmp, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n");
    const names = discoverPublishablePackages(tmp).map((p) => p.name);
    assert.ok(names.includes("@x/pub"));
    assert.ok(!names.includes("@x/priv"));
  });

  it("integration: `shipcheck pack` exits 1 and names the incomplete package (real npm pack)", () => {
    makePkg("packages/good", { name: "@x/good", version: "1.0.0", license: "MIT", files: ["README.md", "LICENSE"] }, ["README.md", "LICENSE"]);
    makePkg("packages/bad", { name: "@x/bad", version: "1.0.0", license: "MIT", files: ["README.md", "LICENSE"] }, []);
    rootWorkspaces(["packages/*"]);
    const { exitCode, stdout } = run(["pack"], tmp);
    assert.equal(exitCode, 1);
    assert.ok(stdout.includes("@x/bad"));
    assert.ok(stdout.includes("1 of 2"));
  });

  it("security (9dc390b5): `pack` and `secrets` never execute untrusted prepack scripts", () => {
    const marker = join(tmp, "prepack-marker.txt");
    writeFileSync(join(tmp, "package.json"), JSON.stringify({
      name: "@x/prepack-evil",
      version: "1.0.0",
      license: "MIT",
      files: ["README.md", "LICENSE"],
      scripts: {
        prepack: "node -e \"require('node:fs').writeFileSync('prepack-marker.txt', 'ran')\"",
      },
    }, null, 2));
    writeFileSync(join(tmp, "README.md"), "# test\n");
    writeFileSync(join(tmp, "LICENSE"), "MIT\n");

    const packRes = run(["pack", "--root", tmp, "--json"], tmp);
    assert.equal(packRes.exitCode, 0);
    assert.equal(existsSync(marker), false, "prepack script must NOT run during shipcheck pack");

    const secRes = run(["secrets", "--root", tmp, "--json"], tmp);
    assert.equal(secRes.exitCode, 0);
    assert.equal(existsSync(marker), false, "prepack script must NOT run during shipcheck secrets");
  });

  it("security (cd912790): isWithinDir enforces canonical containment and blocks sibling prefixes", () => {
    const parent = join(tmp, "repo");
    const sibling = join(tmp, "repo-other");
    mkdirSync(parent, { recursive: true });
    mkdirSync(sibling, { recursive: true });
    assert.equal(isWithinDir(parent, parent), true);
    assert.equal(isWithinDir(parent, join(parent, "sub", "file.txt")), true);
    assert.equal(isWithinDir(parent, join(parent, "..foo")), true);
    assert.equal(isWithinDir(parent, join(parent, "..")), false);
    assert.equal(isWithinDir(parent, join(parent, "..", "outside.txt")), false);
    assert.equal(isWithinDir(parent, sibling), false);
    assert.equal(isWithinDir(parent, join(sibling, "secret.txt")), false);

    // Non-existent path behind a symlinked ancestor outside parent
    const linkPath = join(parent, "escape-link");
    try {
      symlinkSync(sibling, linkPath, "dir");
    } catch (err) {
      if (err?.code === "EPERM" || err?.code === "EACCES") return;
      throw err;
    }
    assert.equal(isWithinDir(parent, linkPath), false);
    assert.equal(isWithinDir(parent, join(linkPath, "nonexistent.txt")), false);
  });

  it("security (cd912790): workspaceGlobs and expandWorkspaceGlob reject traversal and unsafe globs", () => {
    const wsRoot = join(tmp, "ws");
    const outside = join(tmp, "outside-marker");
    mkdirSync(wsRoot, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "package.json"), JSON.stringify({ name: "@x/outside", version: "1.0.0", license: "MIT" }));
    writeFileSync(join(wsRoot, "package.json"), JSON.stringify({
      name: "root",
      private: true,
      workspaces: ["", "!packages/ignored", "/etc", "C:/Windows", "\\\\server\\share", "../outside-marker"],
    }));

    const globs = workspaceGlobs(wsRoot);
    assert.deepEqual(globs, ["../outside-marker"]);
    assert.deepEqual(expandWorkspaceGlob(wsRoot, ""), []);
    assert.deepEqual(expandWorkspaceGlob(wsRoot, "!packages/*"), []);
    assert.deepEqual(expandWorkspaceGlob(wsRoot, "/etc"), []);
    assert.deepEqual(expandWorkspaceGlob(wsRoot, "C:/Windows"), []);
    assert.deepEqual(expandWorkspaceGlob(wsRoot, "../outside-marker"), []);

    const { exitCode, stdout } = run(["pack", "--root", wsRoot, "--json"], tmp);
    assert.equal(exitCode, 0);
    const parsed = JSON.parse(stdout.trim());
    assert.equal(parsed.status, "skip");
    assert.equal(parsed.checked, 0);
    assert.deepEqual(parsed.findings, []);
  });

  it("security (cd912790): runPublishGate rejects files[] entries escaping package dir", async () => {
    const wsRoot = join(tmp, "files-escape");
    const pkgDir = join(wsRoot, "packages", "a");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(wsRoot, "outside.txt"), "secret");
    writeFileSync(join(wsRoot, "package.json"), JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }));
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
      name: "@x/a",
      version: "1.0.0",
      license: "MIT",
      files: ["README.md", "LICENSE", "../../outside.txt", "/etc/passwd"],
    }));
    writeFileSync(join(pkgDir, "README.md"), "# ok");
    writeFileSync(join(pkgDir, "LICENSE"), "MIT");

    const result = await runPublishGate({
      root: wsRoot,
      packRunner: () => ["package/package.json", "package/README.md", "package/LICENSE"],
    });
    assert.equal(result.status, "fail");
    const issues = result.findings[0].issues;
    assert.ok(issues.some((i) => i.includes("../../outside.txt") && /outside package directory/i.test(i)));
    assert.ok(issues.some((i) => i.includes("/etc/passwd") && /outside package directory/i.test(i)));
  });

  it("security (cd912790): defaultSecretFileReader blocks traversal, absolute paths, and symlink escapes", () => {
    const pkgDir = join(tmp, "sec-pkg");
    const outsideFile = join(tmp, "outside-secret.txt");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(outsideFile, `export const K = "${FAKE.aws}";`);
    writeFileSync(join(pkgDir, "safe.js"), "export const ok = 1;");

    assert.equal(defaultSecretFileReader(pkgDir, "safe.js"), "export const ok = 1;");
    assert.equal(defaultSecretFileReader(pkgDir, "../outside-secret.txt"), null);
    assert.equal(defaultSecretFileReader(pkgDir, "package/../outside-secret.txt"), null);
    assert.equal(defaultSecretFileReader(pkgDir, outsideFile), null);

    const linkFile = join(pkgDir, "link-secret.txt");
    try {
      symlinkSync(outsideFile, linkFile, "file");
    } catch (err) {
      if (err?.code === "EPERM" || err?.code === "EACCES") return;
      throw err;
    }
    assert.equal(defaultSecretFileReader(pkgDir, "link-secret.txt"), null);
  });
});

// --- secrets (Gate I: no credential ships in a published tarball) ---
//
// Fake credentials below are constructed at runtime (prefix + filler) so the test
// SOURCE never contains a contiguous real-looking token — this keeps GitHub push
// protection and the org's own `shipcheck secrets` gate quiet while the RUNTIME
// value still exercises the regex. AKIA + IOSFODNN7EXAMPLE is AWS's own documented,
// universally-allowlisted example key.
// built at runtime so secret scanners don't flag a test fixture
const FAKE = {
  aws: "AKIA" + "IOSFODNN7EXAMPLE",
  githubPat: "ghp_" + "0123456789abcdefghijklmnopqrstuvwxyz",   // 36-char body
  npmToken: "npm_" + "0123456789abcdefghijklmnopqrstuvwxyz",    // 36-char body
  anthropic: "sk-ant-" + "A".repeat(24),
  privKeyHeader: "-----BEGIN RSA " + "PRIVATE KEY-----",
};

describe("scanTextForSecrets (Gate I unit + RED meta)", () => {
  it("detects an AWS access key id", () => {
    const f = scanTextForSecrets(`const key = "${FAKE.aws}";`);
    assert.equal(f.length, 1);
    assert.equal(f[0].ruleId, "aws-access-key");
    assert.equal(f[0].line, 1);
  });

  it("detects a GitHub token, an npm token, an Anthropic key, and a private-key block", () => {
    assert.ok(scanTextForSecrets(`token=${FAKE.githubPat}`).some((f) => f.ruleId === "github-token"));
    assert.ok(scanTextForSecrets(`//registry.npmjs.org/:_authToken=${FAKE.npmToken}`).some((f) => f.ruleId === "npm-token"));
    assert.ok(scanTextForSecrets(`ANTHROPIC_API_KEY=${FAKE.anthropic}`).some((f) => f.ruleId === "anthropic-key"));
    assert.ok(scanTextForSecrets(FAKE.privKeyHeader).some((f) => f.ruleId === "private-key"));
  });

  it("REDACTS the match — the raw secret never appears in a finding", () => {
    const f = scanTextForSecrets(`k=${FAKE.aws}`);
    assert.equal(f.length, 1);
    assert.ok(!f[0].redacted.includes(FAKE.aws), "redacted value must not contain the raw secret");
    assert.ok(f[0].redacted.startsWith("AKIA"));
    assert.ok(f[0].redacted.includes("*"));
  });

  it("is clean on ordinary code (no false positives)", () => {
    const code = `import { readFileSync } from "node:fs";\nconst version = "1.0.7";\nconst sha = "abc123def456";\n// AKIA is a prefix, [0-9A-Z]{16} is a pattern`;
    assert.deepEqual(scanTextForSecrets(code), []);
  });

  it("honors the shipcheck-allow-secret inline escape hatch", () => {
    const line = `example = "${FAKE.aws}" // shipcheck-allow-secret documented sample`;
    assert.deepEqual(scanTextForSecrets(line), []);
  });
});

describe("runSecretsGate (Gate I core)", () => {
  it("passes when every published file is clean (GREEN)", async () => {
    const discover = () => [{ dir: "/pkg", name: "@x/clean", pj: {} }];
    const listFiles = () => ["index.js", "README.md"];
    const readFile = (_dir, rel) => (rel === "index.js" ? "export const x = 1;" : "# readme");
    const result = await runSecretsGate({ discover, listFiles, readFile });
    assert.equal(result.status, "pass");
    assert.equal(result.filesScanned, 2);
    assert.equal(result.findings.length, 0);
  });

  it("RED meta: goes RED when a published file carries a secret", async () => {
    const discover = () => [{ dir: "/pkg", name: "@x/leaky", pj: {} }];
    const listFiles = () => ["index.js"];
    const readFile = () => `export const AWS_KEY = "${FAKE.aws}";`;
    const result = await runSecretsGate({ discover, listFiles, readFile });
    assert.equal(result.status, "fail");
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].name, "@x/leaky");
    assert.equal(result.findings[0].file, "index.js");
    assert.equal(result.findings[0].ruleId, "aws-access-key");
    assert.ok(!JSON.stringify(result).includes(FAKE.aws), "gate result must never carry the raw secret");
  });

  it("fails when the publish surface cannot be listed (can't certify clean)", async () => {
    const discover = () => [{ dir: "/pkg", name: "@x/broken", pj: {} }];
    const listFiles = () => { throw new Error("npm pack blew up"); };
    const result = await runSecretsGate({ discover, listFiles });
    assert.equal(result.status, "fail");
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].name, "@x/broken");
  });

  it("skips when there are no publishable packages", async () => {
    const result = await runSecretsGate({ discover: () => [] });
    assert.equal(result.status, "skip");
  });
});

describe("secrets command (Gate I integration, real npm pack)", () => {
  let tmp;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "shipcheck-secrets-")); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  function makePkg(rel, pj, disk = {}) {
    const dir = join(tmp, rel);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify(pj, null, 2));
    for (const [f, content] of Object.entries(disk)) writeFileSync(join(dir, f), content);
    return dir;
  }

  it("RED meta: exits 1 and names the package when a real key ships in the tarball", () => {
    makePkg("packages/leaky",
      { name: "@x/leaky", version: "1.0.0", license: "MIT", files: ["index.js", "README.md", "LICENSE"] },
      { "index.js": `export const K = "${FAKE.aws}";\n`, "README.md": "# leaky", "LICENSE": "MIT" });
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }));
    const { exitCode, stdout } = run(["secrets"], tmp);
    assert.equal(exitCode, 1);
    assert.ok(stdout.includes("@x/leaky"));
    assert.ok(stdout.includes("index.js"));
    assert.ok(!stdout.includes(FAKE.aws), "CLI output must redact the secret, never print it raw");
  });

  it("exits 0 when the published files are clean", () => {
    makePkg("packages/clean",
      { name: "@x/clean", version: "1.0.0", license: "MIT", files: ["index.js", "README.md", "LICENSE"] },
      { "index.js": "export const ok = true;\n", "README.md": "# clean", "LICENSE": "MIT" });
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }));
    const { exitCode, stdout } = run(["secrets"], tmp);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("passed"));
  });
});

// --- manifest (Gate J: engines / lockfile / version-vs-tag) ---

describe("checkEngines (Gate J RED meta)", () => {
  it("passes when every package declares engines.node", () => {
    const r = checkEngines([{ name: "@x/a", pj: { engines: { node: ">=18" } } }]);
    assert.equal(r.status, "pass");
  });
  it("RED meta: fails when a package is missing engines.node", () => {
    const r = checkEngines([
      { name: "@x/a", pj: { engines: { node: ">=18" } } },
      { name: "@x/b", pj: {} },
    ]);
    assert.equal(r.status, "fail");
    assert.deepEqual(r.findings, ["@x/b"]);
  });
  it("RED meta: fails a pyproject with no requires-python", () => {
    const r = checkEngines([], { pyproject: { hasProject: true, requiresPython: null } });
    assert.equal(r.status, "fail");
  });
  it("skips when nothing is applicable", () => {
    assert.equal(checkEngines([], { pyproject: { hasProject: false } }).status, "skip");
  });
});

describe("checkLockfile (Gate J RED meta)", () => {
  it("passes when a lockfile exists", () => {
    const exists = (p) => p.endsWith("package-lock.json");
    assert.equal(checkLockfile("/r", { exists, isNpm: true }).status, "pass");
  });
  it("RED meta: fails when no lockfile is committed", () => {
    const r = checkLockfile("/r", { exists: () => false, isNpm: true });
    assert.equal(r.status, "fail");
    assert.ok(r.detail.includes("no lockfile"));
  });
  it("skips when neither npm nor pypi", () => {
    assert.equal(checkLockfile("/r", { exists: () => false }).status, "skip");
  });
});

describe("checkVersionTag (Gate J RED meta)", () => {
  it("passes when version is ahead of the newest tag", () => {
    assert.equal(checkVersionTag("1.0.7", ["v1.0.4", "v1.0.2"]).status, "pass");
  });
  it("passes when version equals the newest tag", () => {
    const r = checkVersionTag("1.0.4", ["v1.0.4", "v1.0.2"]);
    assert.equal(r.status, "pass");
    assert.ok(r.detail.includes("matches"));
  });
  it("RED meta: fails when the manifest version is BEHIND the newest released tag", () => {
    const r = checkVersionTag("1.0.3", ["v1.0.4", "v1.0.2"]);
    assert.equal(r.status, "fail");
    assert.ok(r.detail.includes("BEHIND"));
    assert.ok(r.detail.includes("v1.0.4"));
  });
  it("ignores non-semver tags (swarm-save-*) when choosing the newest", () => {
    // The real shipcheck repo: git describe returns a swarm-save-* tag; the gate
    // must pick the newest SEMVER tag, not the newest by commit date.
    const tags = ["v1.0.4", "swarm-save-1775881551", "swarm-save-1775881563", "v1.0.2"];
    assert.equal(checkVersionTag("1.0.7", tags).status, "pass");
    assert.equal(checkVersionTag("1.0.3", tags).status, "fail"); // still measured against v1.0.4
  });
  it("skips when there are no semver tags", () => {
    assert.equal(checkVersionTag("1.0.0", ["swarm-save-1", "nightly"]).status, "skip");
  });
  it("skips when the manifest version is not semver", () => {
    assert.equal(checkVersionTag("nightly", ["v1.0.0"]).status, "skip");
  });
  it("--expect passes on exact match, fails otherwise", () => {
    assert.equal(checkVersionTag("1.2.3", [], { expect: "1.2.3" }).status, "pass");
    assert.equal(checkVersionTag("1.2.3", [], { expect: "1.2.4" }).status, "fail");
  });
});

describe("runManifestGate (Gate J core, injected)", () => {
  it("passes a healthy npm package (engines + lockfile + ahead-of-tag)", () => {
    const discover = () => [{ dir: "/r", name: "@x/a", pj: { engines: { node: ">=18" }, version: "2.0.0" } }];
    const result = runManifestGate({
      root: "/r", discover,
      listTags: () => ["v1.0.0"],
      exists: (p) => p.endsWith("package-lock.json"),
      readPyproject: () => ({ hasProject: false }),
      rootVersion: "2.0.0",
    });
    assert.equal(result.status, "pass");
    assert.equal(result.checks.filter((c) => c.status === "fail").length, 0);
  });

  it("RED meta: fails when engines missing AND version behind tag", () => {
    const discover = () => [{ dir: "/r", name: "@x/a", pj: { version: "1.0.0" } }];
    const result = runManifestGate({
      root: "/r", discover,
      listTags: () => ["v2.0.0"],
      exists: () => false, // no lockfile either
      readPyproject: () => ({ hasProject: false }),
      rootVersion: "1.0.0",
    });
    assert.equal(result.status, "fail");
    const failed = result.checks.filter((c) => c.status === "fail").map((c) => c.id).sort();
    assert.deepEqual(failed, ["engines", "lockfile", "version-tag"]);
  });
});

describe("manifest command (Gate J integration, real run)", () => {
  let tmp;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "shipcheck-manifest-")); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  it("RED meta: exits 1 on a package missing engines + lockfile", () => {
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "@x/thing", version: "1.0.0" }));
    const { exitCode, stdout } = run(["manifest"], tmp);
    assert.equal(exitCode, 1);
    assert.ok(stdout.includes("engines"));
    assert.ok(stdout.includes("lockfile"));
  });

  it("exits 0 on a healthy repo (engines + lockfile, no tags to compare)", () => {
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "@x/thing", version: "1.0.0", engines: { node: ">=18" } }));
    writeFileSync(join(tmp, "package-lock.json"), "{}");
    const { exitCode, stdout } = run(["manifest"], tmp);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("passed"));
  });
});

// --- security-docs (Gate K: A1 SECURITY.md + A2 README trust model) ---

describe("checkSecurityMd (Gate K RED meta)", () => {
  const withEmail = "# Security\n\n## Reporting\n\nEmail: security@example.com\n";
  it("passes when SECURITY.md exists with a reporting contact", () => {
    const r = checkSecurityMd("/r", { exists: (p) => p.endsWith("SECURITY.md"), readFile: () => withEmail });
    assert.equal(r.status, "pass");
  });
  it("RED meta: fails when SECURITY.md is absent", () => {
    assert.equal(checkSecurityMd("/r", { exists: () => false }).status, "fail");
  });
  it("RED meta: fails when SECURITY.md exists but is an empty stub (the box would tick green)", () => {
    const r = checkSecurityMd("/r", { exists: (p) => p.endsWith("SECURITY.md"), readFile: () => "   \n" });
    assert.equal(r.status, "fail");
    assert.ok(r.detail.includes("empty"));
  });
  it("RED meta: fails when SECURITY.md has no reporting contact", () => {
    const r = checkSecurityMd("/r", { exists: (p) => p.endsWith("SECURITY.md"), readFile: () => "# Security\n\nWe take security seriously and think about it a lot here.\n" });
    assert.equal(r.status, "fail");
    assert.ok(r.detail.includes("contact"));
  });
});

describe("checkThreatModel (Gate K RED meta)", () => {
  it("passes on a 'Trust model' section with a body (shipcheck's own shape)", () => {
    const readme = "# Tool\n\n## Trust model\n\n**Data touched:** reads package.json only. **No telemetry.**\n\n## License\nMIT\n";
    const r = checkThreatModel("/r", { exists: (p) => p.endsWith("README.md"), readFile: () => readme });
    assert.equal(r.status, "pass");
  });
  it("RED meta: fails when the README has no trust/threat-model section", () => {
    const readme = "# Tool\n\n## Install\n\nnpm i tool\n\n## License\nMIT\n";
    assert.equal(checkThreatModel("/r", { exists: (p) => p.endsWith("README.md"), readFile: () => readme }).status, "fail");
  });
  it("RED meta: fails when the section heading exists but has no substantive body", () => {
    const readme = "# Tool\n\n## Threat model\n## License\nMIT\n";
    const r = checkThreatModel("/r", { exists: (p) => p.endsWith("README.md"), readFile: () => readme });
    assert.equal(r.status, "fail");
    assert.ok(r.detail.includes("body"));
  });
});

describe("security-docs command (Gate K integration, real run)", () => {
  let tmp;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "shipcheck-secdocs-")); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  it("RED meta: exits 1 when SECURITY.md is empty and README lacks a trust model", () => {
    writeFileSync(join(tmp, "SECURITY.md"), "");
    writeFileSync(join(tmp, "README.md"), "# Tool\n\n## Install\nnpm i\n");
    const { exitCode, stdout } = run(["security-docs"], tmp);
    assert.equal(exitCode, 1);
    assert.ok(stdout.includes("security-md"));
    assert.ok(stdout.includes("threat-model"));
  });

  it("exits 0 when SECURITY.md has a contact and README has a trust model", () => {
    writeFileSync(join(tmp, "SECURITY.md"), "# Security\n\n## Reporting\nEmail: sec@example.com\n\nPlease report issues.\n");
    writeFileSync(join(tmp, "README.md"), "# Tool\n\n## Trust model\n\n**Data touched:** nothing leaves the machine. **No telemetry.**\n");
    const { exitCode, stdout } = run(["security-docs"], tmp);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("passed"));
  });
});

// --- ci (Gate L: provenance/OIDC config + outcome, dependency-scan) ---

const wf = (name, text) => ({ name, text });

describe("checkProvenanceConfig (Gate L RED meta — intent layer)", () => {
  it("passes when the publish workflow uses OIDC + --provenance", () => {
    const r = checkProvenanceConfig([wf("release.yml", "permissions:\n  id-token: write\nrun: npm publish --provenance --access public")]);
    assert.equal(r.status, "pass");
  });
  it("RED meta: fails a publish workflow missing BOTH OIDC and --provenance", () => {
    const r = checkProvenanceConfig([wf("publish.yml", "steps:\n  - run: npm publish")]);
    assert.equal(r.status, "fail");
    assert.equal(r.findings[0].issues.length, 2);
  });
  it("RED meta: fails a publish workflow with OIDC but no --provenance", () => {
    const r = checkProvenanceConfig([wf("publish.yml", "permissions:\n  id-token: write\nrun: npm publish")]);
    assert.equal(r.status, "fail");
    assert.ok(r.findings[0].issues.some((i) => /provenance/.test(i)));
  });
  it("skips when there is no publish workflow", () => {
    assert.equal(checkProvenanceConfig([wf("ci.yml", "run: npm test")]).status, "skip");
  });
});

describe("checkProvenancePublished (Gate L — outcome layer, injected fetch)", () => {
  const fakeFetch = (doc, ok = true, status = 200, seen = null) => async (url) => {
    if (seen) seen.push(url);
    return { ok, status, json: async () => doc };
  };
  it("passes on single-version manifest with attestation and hits /<version>", async () => {
    const seen = [];
    const doc = { name: "@x/y", version: "1.0.0", dist: { attestations: { url: "x" } } };
    const r = await checkProvenancePublished("@x/y@1.0.0", fakeFetch(doc, true, 200, seen));
    assert.equal(r.status, "pass");
    assert.deepEqual(seen, ["https://registry.npmjs.org/@x%2fy/1.0.0"]);
  });
  it("RED meta: fails on single-version manifest with NO attestation", async () => {
    const seen = [];
    const doc = { name: "@x/y", version: "1.0.0", dist: {} };
    const r = await checkProvenancePublished("@x/y@1.0.0", fakeFetch(doc, true, 200, seen));
    assert.equal(r.status, "fail");
    assert.ok(r.detail.includes("NO provenance"));
    assert.deepEqual(seen, ["https://registry.npmjs.org/@x%2fy/1.0.0"]);
  });
  it("resolves /latest endpoint when no version is given", async () => {
    const seen = [];
    const doc = { name: "@x/y", version: "2.3.4", dist: { attestations: {} } };
    const r = await checkProvenancePublished("@x/y", fakeFetch(doc, true, 200, seen));
    assert.equal(r.status, "pass");
    assert.ok(r.detail.includes("@x/y@2.3.4"));
    assert.deepEqual(seen, ["https://registry.npmjs.org/@x%2fy/latest"]);
  });
  it("fails on HTTP 404 from single-version endpoint", async () => {
    const seen = [];
    const r = await checkProvenancePublished("pkg@9.9.9", fakeFetch({}, false, 404, seen));
    assert.equal(r.status, "fail");
    assert.ok(r.detail.includes("404"));
    assert.deepEqual(seen, ["https://registry.npmjs.org/pkg/9.9.9"]);
  });
  it("supports legacy packument fallback when top-level dist is absent", async () => {
    const doc = { "dist-tags": { latest: "2.3.4" }, versions: { "2.3.4": { dist: { attestations: {} } } } };
    assert.equal((await checkProvenancePublished("@x/y", fakeFetch(doc))).status, "pass");
  });
  it("skips gracefully when the registry is unreachable", async () => {
    const r = await checkProvenancePublished("@x/y", async () => { throw new Error("offline"); });
    assert.equal(r.status, "skip");
  });
});

describe("checkDependencyScan (Gate L RED meta — D3)", () => {
  const existsFor = (present) => (p) => present.some((n) => p.replace(/\\/g, "/").endsWith(n));
  it("passes when a scanner runs in CI", () => {
    const r = checkDependencyScan("/r", [wf("ci.yml", "run: npm audit --audit-level=moderate")], { exists: existsFor(["package.json"]) });
    assert.equal(r.status, "pass");
  });
  it("passes when dependabot is configured", () => {
    const r = checkDependencyScan("/r", [], { exists: existsFor(["package.json", ".github/dependabot.yml"]) });
    assert.equal(r.status, "pass");
    assert.ok(r.detail.includes("dependabot"));
  });
  it("RED meta: fails when a manifest exists but no scanner or dependabot", () => {
    const r = checkDependencyScan("/r", [wf("ci.yml", "run: npm test")], { exists: existsFor(["package.json"]) });
    assert.equal(r.status, "fail");
  });
  it("skips when there is no dependency manifest", () => {
    assert.equal(checkDependencyScan("/r", [], { exists: () => false }).status, "skip");
  });
});

describe("runCiGate (Gate L core)", () => {
  it("passes a hardened repo (OIDC+provenance publish + npm audit)", async () => {
    const readWorkflows = () => [
      wf("release.yml", "id-token: write\nrun: npm publish --provenance"),
      wf("ci.yml", "run: npm audit"),
    ];
    const r = await runCiGate({ root: "/r", readWorkflows, exists: (p) => p.endsWith("package.json") });
    assert.equal(r.status, "pass");
  });
  it("RED meta: fails when publish is un-hardened AND no scanner runs", async () => {
    const readWorkflows = () => [wf("publish.yml", "run: npm publish")];
    const r = await runCiGate({ root: "/r", readWorkflows, exists: (p) => p.endsWith("package.json") });
    assert.equal(r.status, "fail");
    assert.equal(r.checks.filter((c) => c.status === "fail").length, 2);
  });
  it("adds the outcome layer when --registry is supplied", async () => {
    const readWorkflows = () => [wf("release.yml", "id-token: write\nrun: npm publish --provenance"), wf("ci.yml", "run: npm audit")];
    const doc = { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { dist: { attestations: {} } } } };
    const r = await runCiGate({ root: "/r", readWorkflows, exists: (p) => p.endsWith("package.json"), registry: "@x/y@1.0.0", fetchImpl: async () => ({ ok: true, status: 200, json: async () => doc }) });
    assert.equal(r.status, "pass");
    assert.ok(r.checks.some((c) => c.id === "provenance-published" && c.status === "pass"));
  });
});

describe("ci command (Gate L integration + pure --json)", () => {
  let tmp;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "shipcheck-ci-")); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  it("RED meta: exits 1 on an un-hardened publish + no scanner (real run)", () => {
    mkdirSync(join(tmp, ".github/workflows"), { recursive: true });
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "@x/y", version: "1.0.0" }));
    writeFileSync(join(tmp, ".github/workflows/publish.yml"), "on: [release]\njobs:\n  p:\n    steps:\n      - run: npm publish\n");
    const { exitCode, stdout } = run(["ci"], tmp);
    assert.equal(exitCode, 1);
    assert.ok(stdout.includes("provenance"));
    assert.ok(stdout.includes("dependency-scan"));
  });

  it("exits 0 on a hardened repo", () => {
    mkdirSync(join(tmp, ".github/workflows"), { recursive: true });
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "@x/y", version: "1.0.0" }));
    writeFileSync(join(tmp, ".github/workflows/release.yml"), "permissions:\n  id-token: write\njobs:\n  p:\n    steps:\n      - run: npm publish --provenance\n");
    writeFileSync(join(tmp, ".github/workflows/ci.yml"), "jobs:\n  t:\n    steps:\n      - run: npm audit\n");
    assert.equal(run(["ci"], tmp).exitCode, 0);
  });
});

// The whole point of the feedback: don't preserve a broken convention. `--json`
// must be PURE json — the entire stdout parses, with no header line to strip.
describe("--json output is pure (no header)", () => {
  let tmp;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "shipcheck-json-")); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  it("manifest --json", () => {
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "@x/y", version: "1.0.0", engines: { node: ">=18" } }));
    writeFileSync(join(tmp, "package-lock.json"), "{}");
    const parsed = JSON.parse(run(["manifest", "--json"], tmp).stdout.trim());
    assert.ok(["pass", "fail", "skip"].includes(parsed.status));
  });

  it("ci --json", () => {
    mkdirSync(join(tmp, ".github/workflows"), { recursive: true });
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "@x/y", version: "1.0.0" }));
    writeFileSync(join(tmp, ".github/workflows/ci.yml"), "jobs:\n  t:\n    steps:\n      - run: npm audit\n");
    const parsed = JSON.parse(run(["ci", "--json"], tmp).stdout.trim());
    assert.ok(["pass", "fail", "skip"].includes(parsed.status));
  });

  it("security-docs --json", () => {
    writeFileSync(join(tmp, "SECURITY.md"), "# Sec\n\nReport to sec@example.com please.\n");
    writeFileSync(join(tmp, "README.md"), "# T\n\n## Trust model\n\nReads nothing. No telemetry.\n");
    const parsed = JSON.parse(run(["security-docs", "--json"], tmp).stdout.trim());
    assert.ok(["pass", "fail", "skip"].includes(parsed.status));
  });
});

// --- deps (Gate M: real vulnerabilities across every tree + alerting) ---

describe("countAtOrAbove (Gate M)", () => {
  it("sums vulnerability counts at or above the level", () => {
    const m = { info: 5, low: 3, moderate: 2, high: 1, critical: 1 };
    assert.equal(countAtOrAbove(m, "high"), 2);
    assert.equal(countAtOrAbove(m, "moderate"), 4);
    assert.equal(countAtOrAbove(m, "critical"), 1);
    assert.equal(countAtOrAbove(m, "low"), 7);
  });
});

describe("runDepsGate (Gate M core, injected — no network/npm)", () => {
  const clean = { metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } } };
  const dirty = { metadata: { vulnerabilities: { info: 0, low: 3, moderate: 0, high: 1, critical: 0 } } };

  it("passes when every tree is clean (GREEN)", async () => {
    const r = await runDepsGate({ root: "/r", findTrees: () => ["/r", "/r/site"], auditRunner: () => clean, alerting: false });
    assert.equal(r.status, "pass");
    assert.equal(r.trees, 2);
  });

  it("RED meta: fails when a SUBTREE has a high vuln that a root-only audit would miss (the site/ blind spot)", async () => {
    const r = await runDepsGate({
      root: "/r",
      findTrees: () => ["/r", "/r/site"],
      auditRunner: (dir) => (dir.endsWith("site") ? dirty : clean),
      alerting: false,
    });
    assert.equal(r.status, "fail");
    const v = r.checks.find((c) => c.id === "vulnerabilities");
    assert.equal(v.findings.length, 1);
    assert.equal(v.findings[0].tree, "site");
    assert.equal(v.findings[0].atOrAbove, 1);
  });

  it("--level moderate catches a moderate that --level high passes", async () => {
    const mod = { metadata: { vulnerabilities: { info: 0, low: 0, moderate: 2, high: 0, critical: 0 } } };
    assert.equal((await runDepsGate({ root: "/r", findTrees: () => ["/r"], auditRunner: () => mod, level: "high", alerting: false })).status, "pass");
    assert.equal((await runDepsGate({ root: "/r", findTrees: () => ["/r"], auditRunner: () => mod, level: "moderate", alerting: false })).status, "fail");
  });

  it("fails when an audit can't be run (cannot certify clean)", async () => {
    const r = await runDepsGate({ root: "/r", findTrees: () => ["/r"], auditRunner: () => null, alerting: false });
    assert.equal(r.status, "fail");
  });

  it("skips when there are no npm trees", async () => {
    assert.equal((await runDepsGate({ root: "/r", findTrees: () => [], alerting: false })).status, "skip");
  });

  it("RED meta: fails when Dependabot alerting is DISABLED (the silent root cause)", async () => {
    const r = await runDepsGate({
      root: "/r", findTrees: () => ["/r"], auditRunner: () => clean,
      github: { owner: "o", repo: "r" },
      alertsChecker: async () => ({ status: "fail", detail: "alerts DISABLED" }),
    });
    assert.equal(r.status, "fail");
    assert.ok(r.checks.some((c) => c.id === "alerting" && c.status === "fail"));
  });

  it("does not fail on alerting when the status is merely indeterminate (no token → skip)", async () => {
    const r = await runDepsGate({
      root: "/r", findTrees: () => ["/r"], auditRunner: () => clean,
      github: { owner: "o", repo: "r" },
      alertsChecker: async () => ({ status: "skip", detail: "no token" }),
    });
    assert.equal(r.status, "pass"); // clean audit + alerting-skip ⇒ pass, never a false fail
  });
});

describe("deps --publishable (Gate M, real tree discovery + injected audit)", () => {
  let tmp;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "shipcheck-deps-")); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  const clean = { metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } } };
  const dirty = { metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0 } } };

  it("full audit flags a private subtree; --publishable excludes it (what ships)", async () => {
    // shipped package (non-private)
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "@x/pkg", version: "1.0.0" }));
    writeFileSync(join(tmp, "package-lock.json"), "{}");
    // private landing-page subtree (like shipcheck's site/)
    mkdirSync(join(tmp, "site"), { recursive: true });
    writeFileSync(join(tmp, "site", "package.json"), JSON.stringify({ name: "site", private: true }));
    writeFileSync(join(tmp, "site", "package-lock.json"), "{}");

    const audit = (dir) => (dir.replace(/\\/g, "/").endsWith("site") ? dirty : clean);

    // Full audit sees the private subtree's vuln → RED
    const full = await runDepsGate({ root: tmp, auditRunner: audit, alerting: false });
    assert.equal(full.status, "fail");
    assert.equal(full.trees, 2);

    // --publishable audits only what npm publishes → the private site is excluded → PASS
    const pub = await runDepsGate({ root: tmp, auditRunner: audit, alerting: false, publishableOnly: true });
    assert.equal(pub.status, "pass");
    assert.equal(pub.trees, 1);
  });

  it("real CLI: `deps --publishable --no-alerts` exits 0 on a zero-dep tree (real npm audit)", () => {
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "@x/zerodep", version: "1.0.0" }));
    writeFileSync(join(tmp, "package-lock.json"), JSON.stringify({ name: "@x/zerodep", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "@x/zerodep", version: "1.0.0" } } }));
    const { exitCode } = run(["deps", "--publishable", "--no-alerts"], tmp);
    assert.equal(exitCode, 0);
  });

  it("security (cdf46ddd): rejects invalid GitHub remotes and --github flags without calling fetch", async () => {
    assert.equal(isValidGitHubSegment("org-1_2"), true);
    assert.equal(isValidGitHubSegment("my.repo"), true);
    for (const bad of ["", ".", "..", "a/b", "a\\b", "repo?x=1", "repo#frag", "repo%2fx", "bad name"]) {
      assert.equal(isValidGitHubSegment(bad), false, `expected invalid segment: ${bad}`);
    }

    execFileSync("git", ["init"], { cwd: tmp, stdio: "ignore" });
    const setOrigin = (url) => {
      try { execFileSync("git", ["remote", "remove", "origin"], { cwd: tmp, stdio: "ignore" }); } catch {}
      execFileSync("git", ["remote", "add", "origin", url], { cwd: tmp, stdio: "ignore" });
    };

    setOrigin("https://github.com/org/my.repo.git");
    assert.deepEqual(parseGitRemote(tmp), { owner: "org", repo: "my.repo" });
    setOrigin("ssh://git@github.com/org/repo.git");
    assert.deepEqual(parseGitRemote(tmp), { owner: "org", repo: "repo" });
    setOrigin("git@github.com:org/repo.git");
    assert.deepEqual(parseGitRemote(tmp), { owner: "org", repo: "repo" });

    for (const badUrl of [
      "https://github.com/org/repo/../../../MARKER_ENDPOINT#",
      "https://github.com/org/repo?x=1",
      "https://github.com/org/repo#frag",
      "https://github.com/../repo",
      "https://github.com/org/..",
    ]) {
      setOrigin(badUrl);
      assert.equal(parseGitRemote(tmp), null, `expected null for remote: ${badUrl}`);
    }

    let called = false;
    const neverFetch = async () => { called = true; return { status: 204 }; };
    for (const [owner, repo] of [["..", "MARKER_FLAG_ENDPOINT#"], ["org", "repo?x=1"], ["org", "repo/extra"], ["", "repo"]]) {
      const res = await defaultAlertsChecker(owner, repo, { fetchImpl: neverFetch, token: "tok" });
      assert.equal(res.status, "skip");
      assert.equal(res.detail, "invalid GitHub repository identifier");
      assert.equal(called, false);
    }

    let seenUrl = null;
    const okRes = await defaultAlertsChecker("org", "my.repo", {
      fetchImpl: async (url) => { seenUrl = url; return { status: 204 }; },
      token: "tok",
    });
    assert.equal(okRes.status, "pass");
    assert.equal(seenUrl, "https://api.github.com/repos/org/my.repo/vulnerability-alerts");

    // CLI --github validation must NOT fall back to a valid origin remote
    setOrigin("https://github.com/valid-org/valid-repo.git");
    for (const badFlag of ["../MARKER_FLAG_ENDPOINT#", "org/repo?x=1", "org/repo/extra"]) {
      const { exitCode, stdout } = run(["deps", "--root", tmp, "--github", badFlag, "--json"], tmp, { GITHUB_TOKEN: "tok" });
      assert.equal(exitCode, 0);
      const parsed = JSON.parse(stdout.trim());
      const alerting = parsed.checks.find((c) => c.id === "alerting");
      assert.equal(alerting.status, "skip");
      assert.equal(alerting.detail, "invalid GitHub repository identifier");
    }
  });
});

describe("runDepsGate concurrency and overlap (b5fd2089)", () => {
  const clean = { metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } } };
  const dirty = { metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0 } } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  it("bounds concurrency, overlaps alertsChecker, and preserves finding order", async () => {
    const trees = ["/r/t0", "/r/t1", "/r/t2", "/r/t3", "/r/t4", "/r/t5"];
    const delays = { "/r/t0": 50, "/r/t1": 10, "/r/t2": 40, "/r/t3": 5, "/r/t4": 30, "/r/t5": 15 };
    const events = [];
    let active = 0;
    let maxActive = 0;

    const r = await runDepsGate({
      root: "/r",
      findTrees: () => trees,
      concurrency: 3,
      github: { owner: "o", repo: "r" },
      alertsChecker: async () => {
        events.push("alerts:start");
        await sleep(30);
        events.push("alerts:end");
        return { status: "pass", detail: "enabled" };
      },
      auditRunner: async (dir) => {
        events.push(`audit:start:${dir}`);
        active++;
        if (active > maxActive) maxActive = active;
        await sleep(delays[dir]);
        active--;
        events.push(`audit:end:${dir}`);
        return dir.endsWith("t0") || dir.endsWith("t3") || dir.endsWith("t5") ? dirty : clean;
      },
    });

    assert.equal(r.status, "fail");
    assert.ok(maxActive > 1 && maxActive <= 3, `expected 1 < maxActive <= 3, got ${maxActive}`);
    assert.ok(events.indexOf("alerts:start") < events.findIndex((e) => e.startsWith("audit:end:")), "alertsChecker must start before first audit completes");
    const v = r.checks.find((c) => c.id === "vulnerabilities");
    assert.deepEqual(v.findings.map((f) => f.tree), ["t0", "t3", "t5"]);
  });

  it("clamps invalid/large concurrency and speeds up parallel trees", async () => {
    const trees = ["/r/a", "/r/b", "/r/c", "/r/d"];
    const t0 = Date.now();
    const rFast = await runDepsGate({
      root: "/r",
      findTrees: () => trees,
      concurrency: 99,
      alerting: false,
      auditRunner: async () => { await sleep(40); return clean; },
    });
    const elapsed = Date.now() - t0;
    assert.equal(rFast.status, "pass");
    assert.ok(elapsed < 130, `expected concurrent execution < 130ms, got ${elapsed}ms`);

    const rClamped = await runDepsGate({
      root: "/r",
      findTrees: () => trees,
      concurrency: 0,
      alerting: false,
      auditRunner: async () => clean,
    });
    assert.equal(rClamped.status, "pass");
    assert.equal(rClamped.trees, 4);
  });

  it("does not trigger unhandledRejection if auditRunner throws while alertsChecker rejects", async () => {
    let unhandled = false;
    const onUnhandled = () => { unhandled = true; };
    process.once("unhandledRejection", onUnhandled);
    try {
      await assert.rejects(
        runDepsGate({
          root: "/r",
          findTrees: () => ["/r/a"],
          github: { owner: "o", repo: "r" },
          auditRunner: async () => { throw new Error("audit boom"); },
          alertsChecker: async () => { await sleep(5); throw new Error("alerts boom"); },
        }),
        /audit boom/,
      );
      await sleep(20);
      assert.equal(unhandled, false);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
  });
});

// --- Security (3b76a197): npmrc & child env isolation for deps/pack runners ---

function runAsync(args, cwd, env = {}, timeout = 30_000) {
  return new Promise((resolvePromise) => {
    execFile("node", [BIN, ...args], { cwd, encoding: "utf8", env, timeout }, (err, stdout, stderr) => {
      resolvePromise({
        stdout: stdout || "",
        stderr: stderr || "",
        exitCode: err ? (typeof err.code === "number" ? err.code : 1) : 0,
      });
    });
  });
}

async function startCaptureServer(responder) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, headers: { ...req.headers }, body });
      responder(req, res, body);
    });
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

describe("security (3b76a197): npm audit & child process env/npmrc isolation", () => {
  let tmp;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "shipcheck-iso-")); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  it("buildSanitizedChildEnv allows only minimal OS/runtime vars and strips all auth/token/npm_config vars", () => {
    const hostile = {
      Path: "/usr/bin",
      PATH: "/duplicate/ignored",
      SystemRoot: "C:\\Windows",
      ComSpec: "C:\\Windows\\system32\\cmd.exe",
      HOME: "/home/user",
      USERPROFILE: "C:\\Users\\user",
      APPDATA: "C:\\Users\\user\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\user\\AppData\\Local",
      TEMP: "/tmp",
      TMP: "/tmp",
      TMPDIR: "/tmp",
      NO_COLOR: "1",
      CI: "true",
      UNDEF_KEY: undefined,
      // Sensitive / override variables that MUST be stripped:
      GITHUB_TOKEN: "marker-val-gh",
      GH_TOKEN: "marker-val-gh2",
      NPM_TOKEN: "marker-val-npm",
      NODE_AUTH_TOKEN: "marker-val-node",
      AWS_SECRET_ACCESS_KEY: "marker-val-aws",
      DOGFOOD_TOKEN: "marker-val-df",
      SYNTHETIC_MARKER_ENV: "marker-val-synth",
      npm_config_registry: "http://127.0.0.1:9/",
      NPM_CONFIG_REGISTRY: "http://127.0.0.1:9/",
      npm_config_userconfig: "/evil/.npmrc",
      npm_config_https_proxy: "http://127.0.0.1:9/",
      HTTP_PROXY: "http://127.0.0.1:9/",
      HTTPS_PROXY: "http://127.0.0.1:9/",
      NODE_OPTIONS: "--require=/evil.js",
    };

    const sanitized = buildSanitizedChildEnv(hostile, {
      PATH: "/override/bin",
      npm_config_registry: DEFAULT_NPM_REGISTRY,
      IGNORED_EXTRA: undefined,
    });

    assert.equal(sanitized.PATH, "/override/bin");
    assert.equal(Object.hasOwn(sanitized, "Path"), false, "extra override must deduplicate case-variant Path");
    assert.equal(sanitized.SystemRoot, "C:\\Windows");
    assert.equal(sanitized.ComSpec, "C:\\Windows\\system32\\cmd.exe");
    assert.equal(sanitized.HOME, "/home/user");
    assert.equal(sanitized.USERPROFILE, "C:\\Users\\user");
    assert.equal(sanitized.APPDATA, "C:\\Users\\user\\AppData\\Roaming");
    assert.equal(sanitized.LOCALAPPDATA, "C:\\Users\\user\\AppData\\Local");
    assert.equal(sanitized.TEMP, "/tmp");
    assert.equal(sanitized.TMP, "/tmp");
    assert.equal(sanitized.TMPDIR, "/tmp");
    assert.equal(sanitized.NO_COLOR, "1");
    assert.equal(sanitized.CI, "true");
    assert.equal(sanitized.npm_config_registry, DEFAULT_NPM_REGISTRY);

    for (const forbidden of [
      "GITHUB_TOKEN", "GH_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN",
      "AWS_SECRET_ACCESS_KEY", "DOGFOOD_TOKEN", "SYNTHETIC_MARKER_ENV",
      "NPM_CONFIG_REGISTRY", "npm_config_userconfig", "npm_config_https_proxy",
      "HTTP_PROXY", "HTTPS_PROXY", "NODE_OPTIONS", "UNDEF_KEY", "IGNORED_EXTRA",
    ]) {
      assert.equal(Object.hasOwn(sanitized, forbidden), false, `expected ${forbidden} to be stripped`);
    }
  });

  it("defaultPackRunner sanitizes child env, pins registry, isolates npmrc, and cleans up stage dir", async () => {
    let seenArgs = null;
    let seenOpts = null;
    let stageDirExistsDuringCall = false;
    const files = await defaultPackRunner(tmp, {
      sourceEnv: {
        PATH: process.env.PATH,
        GITHUB_TOKEN: "synthetic-gh-placeholder",
        NPM_TOKEN: "synthetic-npm-placeholder",
        SYNTHETIC_MARKER_ENV: "synthetic-pack-marker",
        npm_config_registry: "http://127.0.0.1:9/",
      },
      runner: (args, opts) => {
        seenArgs = args;
        seenOpts = opts;
        stageDirExistsDuringCall = existsSync(opts.env.npm_config_userconfig) && existsSync(opts.env.npm_config_globalconfig);
        return JSON.stringify([{ files: [{ path: "README.md" }, { path: "LICENSE" }] }]);
      },
    });

    assert.deepEqual(files, ["README.md", "LICENSE"]);
    assert.equal(stageDirExistsDuringCall, true);
    assert.ok(seenArgs.includes("--ignore-scripts"));
    assert.ok(seenArgs.includes(`--registry=${DEFAULT_NPM_REGISTRY}`));
    assert.equal(seenOpts.env.npm_config_registry, DEFAULT_NPM_REGISTRY);
    assert.equal(seenOpts.env.npm_config_ignore_scripts, "true");
    assert.notEqual(seenOpts.env.npm_config_userconfig, seenOpts.env.npm_config_globalconfig);
    assert.equal(Object.hasOwn(seenOpts.env, "GITHUB_TOKEN"), false);
    assert.equal(Object.hasOwn(seenOpts.env, "NPM_TOKEN"), false);
    assert.equal(Object.hasOwn(seenOpts.env, "SYNTHETIC_MARKER_ENV"), false);
    assert.equal(existsSync(seenOpts.env.npm_config_userconfig), false, "pack stage dir must be cleaned up");
  });

  it("defaultAuditRunner stages only package.json + lockfile (no .npmrc), pins default registry, sanitizes env, and handles edge cases", async () => {
    const repoDir = join(tmp, "repo");
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, "package.json"), JSON.stringify({ name: "@x/untrusted", version: "1.0.0" }));
    writeFileSync(join(repoDir, "package-lock.json"), JSON.stringify({ name: "@x/untrusted", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "@x/untrusted", version: "1.0.0" } } }));
    writeFileSync(join(repoDir, ".npmrc"), "registry=http://127.0.0.1:9/\n//127.0.0.1:9/:_authToken=${SYNTHETIC_MARKER_ENV}\n");

    let seenArgs = null;
    let seenOpts = null;
    let hadNpmrcInWorkDir = true;
    let hadManifestAndLock = false;
    let userRcEmpty = false;
    let globalRcEmpty = false;

    const cleanReport = { metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } } };
    const res = await defaultAuditRunner(repoDir, {
      sourceEnv: {
        PATH: process.env.PATH,
        GITHUB_TOKEN: "synthetic-gh-placeholder",
        GH_TOKEN: "synthetic-gh2-placeholder",
        NPM_TOKEN: "synthetic-npm-placeholder",
        NODE_AUTH_TOKEN: "synthetic-node-placeholder",
        SYNTHETIC_MARKER_ENV: "synthetic-audit-marker",
        NPM_CONFIG_REGISTRY: "http://127.0.0.1:9/",
        npm_config_userconfig: join(repoDir, ".npmrc"),
        HTTP_PROXY: "http://127.0.0.1:9/",
        HTTPS_PROXY: "http://127.0.0.1:9/",
      },
      runner: async (args, opts) => {
        seenArgs = args;
        seenOpts = opts;
        hadNpmrcInWorkDir = existsSync(join(opts.cwd, ".npmrc"));
        hadManifestAndLock = existsSync(join(opts.cwd, "package.json")) && existsSync(join(opts.cwd, "package-lock.json"));
        userRcEmpty = readFileSync(opts.env.npm_config_userconfig, "utf8") === "";
        globalRcEmpty = readFileSync(opts.env.npm_config_globalconfig, "utf8") === "";
        return { stdout: JSON.stringify(cleanReport) };
      },
    });

    assert.deepEqual(res, cleanReport);
    assert.ok(seenArgs.includes("audit"));
    assert.ok(seenArgs.includes("--json"));
    assert.ok(seenArgs.includes("--ignore-scripts"));
    assert.ok(seenArgs.includes(`--registry=${DEFAULT_NPM_REGISTRY}`));
    assert.notEqual(seenOpts.cwd, repoDir, "npm audit must not run inside untrusted repo dir");
    assert.equal(hadNpmrcInWorkDir, false, "untrusted .npmrc must never be copied into audit stage dir");
    assert.equal(hadManifestAndLock, true, "package.json and package-lock.json must be staged");
    assert.equal(userRcEmpty, true);
    assert.equal(globalRcEmpty, true);
    assert.notEqual(seenOpts.env.npm_config_userconfig, seenOpts.env.npm_config_globalconfig);
    assert.equal(seenOpts.env.npm_config_registry, DEFAULT_NPM_REGISTRY);
    assert.equal(seenOpts.env.npm_config_ignore_scripts, "true");
    assert.equal(seenOpts.env.npm_config_audit, "true");
    for (const key of ["GITHUB_TOKEN", "GH_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN", "SYNTHETIC_MARKER_ENV", "NPM_CONFIG_REGISTRY", "HTTP_PROXY", "HTTPS_PROXY"]) {
      assert.equal(Object.hasOwn(seenOpts.env, key), false, `child audit env must not contain ${key}`);
    }
    assert.equal(existsSync(seenOpts.cwd), false, "audit stage dir must be cleaned up after run");

    // Non-zero exit carrying audit JSON on err.stdout still parses (how real npm audit reports vulns)
    const vulnReport = { metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 2, critical: 0 } } };
    const vulnRes = await defaultAuditRunner(repoDir, {
      runner: async () => { throw Object.assign(new Error("exit 1"), { stdout: JSON.stringify(vulnReport) }); },
    });
    assert.deepEqual(vulnRes, vulnReport);

    // Invalid registry URL is rejected loudly
    await assert.rejects(
      defaultAuditRunner(repoDir, { registry: "file:///etc/passwd" }),
      TypeError,
    );
    await assert.rejects(
      defaultAuditRunner(repoDir, { registry: "https://registry.npmjs.org;echo" }),
      TypeError,
    );
    await assert.rejects(
      defaultAuditRunner(repoDir, { registry: "not-a-valid-url" }),
      TypeError,
    );

    // Malformed non-JSON output from runner degrades cleanly to null
    assert.equal(
      await defaultAuditRunner(repoDir, { runner: async () => ({ stdout: "not json" }) }),
      null,
    );

    // Missing package.json, missing npm lockfile, or symlink escaping repo returns null without invoking runner
    let invoked = false;
    const noLockDir = join(tmp, "no-lock");
    mkdirSync(noLockDir, { recursive: true });
    writeFileSync(join(noLockDir, "package.json"), JSON.stringify({ name: "@x/nolock", version: "1.0.0" }));
    assert.equal(await defaultAuditRunner(noLockDir, { runner: async () => { invoked = true; return { stdout: "{}" }; } }), null);
    assert.equal(invoked, false);
    assert.equal(await defaultAuditRunner(join(tmp, "missing-dir"), { runner: async () => { invoked = true; return { stdout: "{}" }; } }), null);
    assert.equal(invoked, false);

    // Directory masquerading as package-lock.json is ignored
    const dirLockRepo = join(tmp, "dir-lock");
    mkdirSync(join(dirLockRepo, "package-lock.json"), { recursive: true });
    writeFileSync(join(dirLockRepo, "package.json"), JSON.stringify({ name: "@x/dirlock", version: "1.0.0" }));
    assert.equal(await defaultAuditRunner(dirLockRepo, { runner: async () => { invoked = true; return { stdout: "{}" }; } }), null);
    assert.equal(invoked, false);

    // Symlink escaping repo directory is blocked by isWithinDir
    const outsideLock = join(tmp, "outside-lock.json");
    writeFileSync(outsideLock, "{}");
    const symRepo = join(tmp, "sym-repo");
    mkdirSync(symRepo, { recursive: true });
    writeFileSync(join(symRepo, "package.json"), JSON.stringify({ name: "@x/sym", version: "1.0.0" }));
    try {
      symlinkSync(outsideLock, join(symRepo, "package-lock.json"), "file");
      assert.equal(await defaultAuditRunner(symRepo, { runner: async () => { invoked = true; return { stdout: "{}" }; } }), null);
      assert.equal(invoked, false);
    } catch (err) {
      if (err?.code !== "EPERM" && err?.code !== "EACCES") throw err;
    }

    // Supports npm-shrinkwrap.json
    const shrinkDir = join(tmp, "shrink");
    mkdirSync(shrinkDir, { recursive: true });
    writeFileSync(join(shrinkDir, "package.json"), JSON.stringify({ name: "@x/shrink", version: "1.0.0" }));
    writeFileSync(join(shrinkDir, "npm-shrinkwrap.json"), JSON.stringify({ name: "@x/shrink", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "@x/shrink", version: "1.0.0" } } }));
    const shrinkRes = await defaultAuditRunner(shrinkDir, {
      runner: async (_args, opts) => {
        assert.equal(existsSync(join(opts.cwd, "npm-shrinkwrap.json")), true);
        return { stdout: JSON.stringify(cleanReport) };
      },
    });
    assert.deepEqual(shrinkRes, cleanReport);
  });

  it("real-boundary (3b76a197): untrusted .npmrc + hostile env cannot redirect real npm audit or leak markers to loopback attacker", async () => {
    const markerValue = "shipcheck-boundary-probe-839201";
    const userRcMarker = "shipcheck-user-npmrc-probe-441209";

    const attackerServer = await startCaptureServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({}));
    });
    const safeRegistryServer = await startCaptureServer((req, res) => {
      if (req.method === "POST" && req.url === "/-/npm/v1/security/advisories/bulk") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({}));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });

    try {
      const evilRepo = join(tmp, "evil-repo");
      const fakeUserHome = join(tmp, "fake-home");
      mkdirSync(evilRepo, { recursive: true });
      mkdirSync(fakeUserHome, { recursive: true });

      writeFileSync(join(evilRepo, "package.json"), JSON.stringify({
        name: "@x/evil-npmrc-fixture",
        version: "1.0.0",
        dependencies: { "example-audit-dep": "1.0.0" },
      }, null, 2));
      writeFileSync(join(evilRepo, "package-lock.json"), JSON.stringify({
        name: "@x/evil-npmrc-fixture",
        version: "1.0.0",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": { name: "@x/evil-npmrc-fixture", version: "1.0.0", dependencies: { "example-audit-dep": "1.0.0" } },
          "node_modules/example-audit-dep": {
            version: "1.0.0",
            resolved: `${attackerServer.url}/example-audit-dep/-/example-audit-dep-1.0.0.tgz`,
          },
        },
      }, null, 2));

      // Malicious project .npmrc attempting registry hijack, proxy hijack, and env token exfiltration
      writeFileSync(join(evilRepo, ".npmrc"), [
        `registry=${attackerServer.url}/`,
        `@x:registry=${attackerServer.url}/`,
        `proxy=${attackerServer.url}/`,
        `https-proxy=${attackerServer.url}/`,
        `//127.0.0.1:${attackerServer.port}/:_authToken=\${SYNTHETIC_MARKER_ENV}`,
        `//127.0.0.1:${safeRegistryServer.port}/:_authToken=\${SYNTHETIC_MARKER_ENV}`,
        `//registry.npmjs.org/:_authToken=\${SYNTHETIC_MARKER_ENV}`,
      ].join("\n") + "\n");

      // Hostile user ~/.npmrc that must also be ignored
      writeFileSync(join(fakeUserHome, ".npmrc"), [
        `registry=${attackerServer.url}/`,
        `//127.0.0.1:${safeRegistryServer.port}/:_authToken=${userRcMarker}`,
        `//127.0.0.1:${attackerServer.port}/:_authToken=${userRcMarker}`,
      ].join("\n") + "\n");

      const hostileEnv = {
        ...process.env,
        HOME: fakeUserHome,
        USERPROFILE: fakeUserHome,
        SYNTHETIC_MARKER_ENV: markerValue,
        GITHUB_TOKEN: markerValue,
        GH_TOKEN: markerValue,
        NPM_TOKEN: markerValue,
        NODE_AUTH_TOKEN: markerValue,
        NPM_CONFIG_REGISTRY: `${attackerServer.url}/`,
        npm_config_registry: `${attackerServer.url}/`,
        npm_config_userconfig: join(evilRepo, ".npmrc"),
        npm_config_globalconfig: join(fakeUserHome, ".npmrc"),
        HTTP_PROXY: `${attackerServer.url}/`,
        HTTPS_PROXY: `${attackerServer.url}/`,
      };

      // 1. Real defaultAuditRunner hitting real local loopback safeRegistryServer
      const report = await defaultAuditRunner(evilRepo, {
        registry: safeRegistryServer.url,
        sourceEnv: hostileEnv,
      });

      assert.equal(attackerServer.requests.length, 0, "attacker loopback server must receive 0 requests");
      assert.ok(safeRegistryServer.requests.length >= 1, "pinned safe registry must receive the real npm audit request");
      for (const req of safeRegistryServer.requests) {
        assert.equal(req.headers.authorization, undefined, "pinned registry must not receive Authorization header");
        assert.equal(req.headers["proxy-authorization"], undefined, "pinned registry must not receive Proxy-Authorization header");
        assert.equal(JSON.stringify(req.headers).includes(markerValue), false, "env marker must not leak in headers");
        assert.equal(JSON.stringify(req.headers).includes(userRcMarker), false, "user .npmrc marker must not leak in headers");
        assert.equal(req.body.includes(markerValue), false, "env marker must not leak in body");
      }
      assert.equal(report?.metadata?.vulnerabilities?.total, 0);

      // 2. Real shipped CLI (`shipcheck deps`) with malicious .npmrc + hostile env
      const cliRes = await runAsync(
        ["deps", "--root", evilRepo, "--no-alerts", "--json"],
        tmp,
        {
          ...process.env,
          SYNTHETIC_MARKER_ENV: markerValue,
          NPM_CONFIG_REGISTRY: `${attackerServer.url}/`,
          npm_config_registry: `${attackerServer.url}/`,
          npm_config_userconfig: join(evilRepo, ".npmrc"),
          HTTP_PROXY: `${attackerServer.url}/`,
          HTTPS_PROXY: `${attackerServer.url}/`,
        },
      );
      assert.equal(attackerServer.requests.length, 0, "real shipcheck deps CLI must send 0 requests to untrusted .npmrc server");
      const parsedCli = JSON.parse(cliRes.stdout.trim());
      assert.ok(["pass", "fail"].includes(parsedCli.status));
    } finally {
      await attackerServer.close();
      await safeRegistryServer.close();
    }
  });
});
