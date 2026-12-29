import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WORKFLOW_PATH = join(
  import.meta.dirname,
  "..",
  ".github",
  "workflows",
  "repomesh-broadcast.yml",
);

const WORKFLOW = readFileSync(WORKFLOW_PATH, "utf8");

function extractProvenanceScript(yaml) {
  const match = yaml.match(
    /cat > \/tmp\/repomesh\/build-provenance\.mjs << 'SCRIPT'\r?\n([\s\S]*?)\r?\n([ \t]*)SCRIPT/,
  );
  assert.ok(match, "expected quoted build-provenance.mjs SCRIPT heredoc");
  const indent = match[2];
  return match[1]
    .split(/\r?\n/)
    .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
    .join("\n");
}

describe("repomesh-broadcast workflow hardening", () => {
  it("does not use an unquoted PROVEOF heredoc", () => {
    assert.doesNotMatch(WORKFLOW, /<<\s*PROVEOF\b/);
    assert.doesNotMatch(WORKFLOW, /\bPROVEOF\b/);
  });

  it("does not embed GH_TOKEN in git remote URLs or use x-access-token", () => {
    assert.doesNotMatch(WORKFLOW, /x-access-token/);
    assert.doesNotMatch(WORKFLOW, /git remote set-url origin/);
  });

  it("uses gh auth setup-git, disables terminal prompts, and cleans up /tmp/repomesh-ledger", () => {
    const setupIdx = WORKFLOW.indexOf("gh auth setup-git --hostname github.com");
    const cloneIdx = WORKFLOW.indexOf("gh repo clone ");
    const pushIdx = WORKFLOW.indexOf('git push origin "$BRANCH"');

    assert.ok(setupIdx !== -1, "expected gh auth setup-git --hostname github.com");
    assert.ok(cloneIdx !== -1, "expected gh repo clone");
    assert.ok(pushIdx !== -1, "expected git push origin");
    assert.ok(setupIdx < cloneIdx, "gh auth setup-git must run before gh repo clone");
    assert.ok(cloneIdx < pushIdx, "gh repo clone must run before git push");

    assert.match(WORKFLOW, /GIT_TERMINAL_PROMPT:\s*"0"/);
    assert.match(WORKFLOW, /trap 'rm -rf \/tmp\/repomesh-ledger' EXIT/);
  });

  it("serializes SLSA v1 provenance safely when git tags contain double quotes", () => {
    const script = extractProvenanceScript(WORKFLOW);
    const dir = mkdtempSync(join(tmpdir(), "shipcheck-prov-"));
    try {
      const outPath = join(dir, "provenance.json");
      assert.ok(
        script.includes('"/tmp/repomesh/provenance.json"'),
        "expected provenance script to write /tmp/repomesh/provenance.json",
      );
      const patched = script.replace(
        '"/tmp/repomesh/provenance.json"',
        JSON.stringify(outPath),
      );
      const scriptPath = join(dir, "build-provenance.mjs");
      writeFileSync(scriptPath, patched, "utf8");

      const env = {
        ...process.env,
        REPO_ID: "mcp-tool-shop-org/shipcheck",
        VERSION: 'v1.0.0"marker',
        COMMIT: "0123456789abcdef0123456789abcdef01234567",
        RUNNER_OS: "Linux",
        RUNNER_ARCH: "X64",
        RUN_ID: "123456789",
      };

      execFileSync("node", [scriptPath], { env, encoding: "utf8", timeout: 10_000 });

      const raw = readFileSync(outPath, "utf8");
      assert.ok(raw.endsWith("\n"), "expected trailing newline");
      const data = JSON.parse(raw);

      assert.deepStrictEqual(Object.keys(data), [
        "_type",
        "subject",
        "buildDefinition",
        "runDetails",
      ]);
      assert.equal(data._type, "https://slsa.dev/provenance/v1");
      assert.deepStrictEqual(data.subject, {
        repo: "mcp-tool-shop-org/shipcheck",
        version: 'v1.0.0"marker',
        commit: "0123456789abcdef0123456789abcdef01234567",
      });
      assert.deepStrictEqual(data.buildDefinition, {
        buildType: "https://github.com/actions/runner",
        externalParameters: {
          workflow: ".github/workflows/repomesh-broadcast.yml",
          trigger: "release:published",
        },
      });
      assert.deepStrictEqual(Object.keys(data.runDetails), ["builder", "metadata"]);
      assert.deepStrictEqual(data.runDetails.builder, {
        id: "https://github.com/actions/runner/Linux/X64",
      });
      assert.deepStrictEqual(Object.keys(data.runDetails.metadata), [
        "invocationId",
        "startedOn",
      ]);
      assert.equal(
        data.runDetails.metadata.invocationId,
        "https://github.com/mcp-tool-shop-org/shipcheck/actions/runs/123456789",
      );
      assert.match(
        data.runDetails.metadata.startedOn,
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
      );
      assert.equal(raw, JSON.stringify(data, null, 2) + "\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
