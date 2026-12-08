# Contributing to `@mcptoolshop/shipcheck`

Thank you for contributing to `@mcptoolshop/shipcheck`!

## Development Setup

1. Clone the repository and install dev dependencies using the committed lockfile (Node >= 18 required; CI runs on Node 24):

   ```bash
   npm ci
   ```

2. Run the unit, integration, and `fast-check` property-based fuzz test suites:

   ```bash
   npm test
   ```

3. Run the full self-verification gate (all executed Shipcheck gates against the repo):

   ```bash
   npm run verify
   ```

4. Verify dependencies, architecture boundaries, and tarball packaging:

   ```bash
   npm audit --audit-level=high
   npm audit --prefix site --audit-level=high
   npx --yes @dogfood-lab/atlas@1.28.0 check
   npm pack --dry-run
   ```

## Pull Request Guidelines

- Keep changes focused and ensure `npm test` and `npm run verify` pass with zero failures or warnings.
- Keep `bin/shipcheck.mjs` zero-runtime-dependency (Node built-ins only; `@mcptoolshop/site-theme` remains an optional peer dependency and `fast-check` stays a `devDependency`).
- Add or update unit, integration, and `fast-check` property-based fuzz tests in `test/` for any new or modified behavior.
- If you add, remove, or reorganize modules across repository boundaries, verify `atlas/boundaries.yaml` and run `npx --yes @dogfood-lab/atlas@1.28.0 check`.
- Never commit secrets, tokens, credentials, local machine paths, or personal information.
- Do not open public issues for security vulnerabilities; see [SECURITY.md](SECURITY.md) for private reporting instructions.
