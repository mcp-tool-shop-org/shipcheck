import type { SiteConfig } from '@mcptoolshop/site-theme';

export const config: SiteConfig = {
  title: 'Shipcheck',
  description: 'Product standards for MCP Tool Shop — 31 hard gates (A–D), 4 soft gates (E), optional gates F–G, and executed artifact gates H–M.',
  logoBadge: 'SC',
  brandName: 'Shipcheck',
  repoUrl: 'https://github.com/mcp-tool-shop-org/shipcheck',
  npmUrl: 'https://www.npmjs.com/package/@mcptoolshop/shipcheck',
  handbookUrl: 'handbook/',
  handbookLabel: 'Handbook',
  footerText: 'MIT Licensed — built by <a href="https://mcp-tool-shop.github.io/" style="color:var(--color-muted);text-decoration:underline">MCP Tool Shop</a>',

  hero: {
    badge: 'v1.0.10 · Node 18+ · MIT',
    headline: 'Ship products,',
    headlineAccent: 'not prototypes.',
    description: '31 hard-gate items (A–D), 4 soft-gate items (E), optional verification gates F–G (dogfood, front-door), and executed artifact gates H–M (pack, secrets, manifest, security-docs, ci, deps). Define what "done" means before anything ships.',
    primaryCta: { href: '#quickstart', label: 'Get started' },
    secondaryCta: { href: 'handbook/', label: 'Read the Handbook' },
    previews: [
      {
        label: 'Initialize',
        code: 'npx @mcptoolshop/shipcheck init',
      },
      {
        label: 'Audit gate',
        code: 'npx @mcptoolshop/shipcheck audit',
      },
      {
        label: 'Run artifact gates',
        code: 'npx @mcptoolshop/shipcheck pack',
      },
    ],
  },

  sections: [
    {
      kind: 'features',
      id: 'why',
      title: 'Why shipcheck',
      subtitle: '"Done" used to mean the code works. That\'s not enough.',
      features: [
        {
          title: 'What, not how',
          desc: 'The 35-item Ship Gate says what must be true, not how to implement it. TypeScript, Python, .NET, Rust, Go — the standard stays language-agnostic.',
        },
        {
          title: 'No checkbox shame',
          desc: 'Applicability tags ([all], [npm], [mcp], [cli], [desktop], [vsix], [container]) let you mark SKIP: with a reason wherever an item does not apply.',
        },
        {
          title: 'Executed artifact gates (H–M)',
          desc: 'audit counts boxes; pack, secrets, manifest, security-docs, ci, and deps read the real tarballs, lockfiles, and workflows and exit 1 on real defects.',
        },
      ],
    },
    {
      kind: 'data-table',
      id: 'standards',
      title: 'Standards',
      subtitle: 'Checklist gates A–E, optional gates F–G, and executed artifact gates H–M.',
      columns: ['Gate / Standard', 'What it covers'],
      rows: [
        ['Hard Gates A–D (31 items)', 'Release-blocking checks: Security Baseline (8), Error Handling (7), Operator Docs (7), and Shipping Hygiene (9)'],
        ['Soft Gate E (4 items)', 'Identity checks that define "whole" without blocking release: logo, translations, landing page, and repo metadata'],
        ['Gate F — Dogfood Freshness', 'Verifies a fresh, passing testing-os dogfood record with required, warn-only, or exempt enforcement modes'],
        ['Gate G — Front Door', 'Verifies README, AGENTS.md, and llms.txt claims against evidence via optional @mcptoolshop/site-theme/front-door'],
        ['Gates H–M — Executed Artifact Gates', 'Machine-checked CLI gates: pack (H), secrets (I), manifest (J), security-docs (K), ci OIDC/provenance (L), and recursive deps audit (M)'],
        ['Error Contract', 'Tier 1 error shape (code, message, hint, retryable) for all repos and Tier 2 exit codes (0, 1, 2, 3) for CLI, MCP, and desktop apps'],
      ],
    },
    {
      kind: 'code-cards',
      id: 'quickstart',
      title: 'Get started',
      cards: [
        {
          title: 'Initialize & audit',
          code: '# Scaffold SHIP_GATE.md, SECURITY.md, CHANGELOG.md, SCORECARD.md\nnpx @mcptoolshop/shipcheck init\n\n# Audit checklist progress (exits 0 when all hard gates pass)\nnpx @mcptoolshop/shipcheck audit',
        },
        {
          title: 'Executed artifact gates (H–M)',
          code: 'npx @mcptoolshop/shipcheck pack\nnpx @mcptoolshop/shipcheck secrets\nnpx @mcptoolshop/shipcheck manifest\nnpx @mcptoolshop/shipcheck security-docs\nnpx @mcptoolshop/shipcheck ci\nnpx @mcptoolshop/shipcheck deps',
        },
        {
          title: 'Error shape (Tier 1)',
          code: '// Every user-facing error must include:\ninterface StructuredError {\n  code: string;      // e.g. "INPUT_TEXT_EMPTY"\n  message: string;   // human-readable summary\n  hint: string;      // actionable next step\n  cause?: string;    // upstream error detail\n  retryable?: boolean;\n}',
        },
        {
          title: 'Exit codes (Tier 2)',
          code: '// For CLI, MCP, and desktop apps:\n// 0 = OK\n// 1 = User error (bad input, missing config)\n// 2 = Runtime error (crash, backend failure)\n// 3 = Partial success (some items succeeded)\n// Namespaces: IO_, CONFIG_, PERM_, DEP_, RUNTIME_, PARTIAL_, INPUT_, STATE_',
        },
      ],
    },
  ],
};
