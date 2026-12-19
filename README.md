<p align="center">
  <img src="./assets/banner.svg" alt="redhand — anti-cheat Stop hook, MCP server & CLI for coding agents" width="100%" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/redhand"><img src="https://img.shields.io/npm/v/redhand.svg?color=ef4444" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/redhand"><img src="https://img.shields.io/npm/dm/redhand.svg" alt="npm downloads" /></a>
  <a href="https://github.com/crocs/redhand/actions/workflows/ci.yml"><img src="https://github.com/crocs/redhand/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg" alt="Node >= 20" />
  <img src="https://img.shields.io/badge/dependencies-0-ef4444.svg" alt="Zero runtime dependencies" />
</p>

You leave a coding agent running for ten minutes. It comes back smiling: *"All tests pass, build is green."* Then you open the diff and find `it.skip(...)`, `// @ts-ignore`, an empty `catch {}`, a leftover `throw new Error("not implemented")`, and a renamed export that broke two other files.

**redhand** catches those shortcuts deterministically before the agent gets to stop.

- **Zero runtime dependencies** — plain TypeScript compiled to Node 20+, cold-starts in ~30ms.
- **Works with or without Git** — diffs against `git`, automatic local pre-edit snapshots in plain folders, or full static scans.
- **Ships as a single bundle** — native Stop & PreToolUse hooks, STDIO MCP server, `SKILL.md`, CLI, and GitHub Action for **Claude Code**, **OpenAI Codex**, **Antigravity**, and **Cursor**.

<p align="center">
  <img src="./assets/demo.svg" alt="redhand catching skipped tests, ts-ignore, empty catch blocks, and broken imports" width="100%" />
</p>

## Why prompts alone fail

Once a long session fills up the context window, coding agents routinely drift away from markdown instructions in `CLAUDE.md` or `AGENTS.md` and optimize for making the terminal look green.

Instead of asking the model nicely, **redhand** wires into the harness lifecycle:

1. `SessionStart` & `PreToolUse` (`beforeShellExecution` in Cursor) record any pre-existing uncommitted files (so the agent is never blamed for your own work-in-progress), block `git commit --no-verify` / `HUSKY=0`, and snapshot touched files in folders without Git.
2. `Stop` runs all detectors strictly against what the agent changed during the turn (skipping pure Q&A turns with zero edits).
3. If violations are found, the hook blocks completion (`exit 2` in Claude Code & Codex CLI, `{"decision":"continue"}` in Antigravity, `{"followup_message":...}` in Cursor) and hands the exact `file:line` list back to the agent so it fixes the code honestly. A configurable block cap (`maxStopBlocks: 3`) prevents infinite loops.

## Quick start

Run immediately on any project with a single command (no install required):

```bash
# Audit pending changes (auto: Git diff -> non-Git snapshots -> full scan)
npx redhand check

# Full scan of any folder (no Git required)
npx redhand scan ./my-app

# Inspect exported symbols and every dependent file (TS/JS & Python)
npx redhand blast src/auth.ts
```

### Install into your coding agents in one command

```bash
# Install hooks, SKILL.md, rules, and MCP server into all supported agents + Git pre-commit
npx redhand install --target all --scope project

# Or install machine-wide for a specific agent
npx redhand install --target claude --scope global
npx redhand install --target antigravity --scope global
npx redhand install --target codex --scope global
npx redhand install --target cursor --scope project
```

<details>
<summary>Or clone and build from source</summary>

```bash
git clone https://github.com/crocs/redhand.git
cd redhand
npm install
npm run build
node ./dist/cli.js install --target all --scope global
```
</details>

### Direct plugin installation

| Agent | What gets loaded |
| --- | --- |
| **Antigravity** | Root `plugin.json`, `hooks.json` (`SessionStart` + `PreToolUse` + `Stop`), `mcp_config.json`, `skills/redhand/SKILL.md`, `rules/AGENTS.md` |
| **Claude Code** | `.claude-plugin/plugin.json`, `hooks/claude-hooks.json` (`exit 2` Stop guard), `skills/redhand/SKILL.md`, built-in MCP |
| **OpenAI Codex** | `.codex/hooks.json` (`SessionStart` + `PreToolUse` + `exit 2` `Stop` guard), `skills/redhand/SKILL.md`, MCP server (`redhand mcp`) |
| **Cursor** | `.cursor/hooks.json` (`sessionStart` + `beforeShellExecution` + `stop` `followup_message` guard), `.cursor/skills/redhand/SKILL.md`, `.cursor/rules/redhand.mdc`, `.cursor/mcp.json` |

## What it catches

Fast static detectors covering TypeScript, JavaScript, Python, Go, Rust, and project configs:

| Detector | What it flags |
| --- | --- |
| `test-tampering` | Added `.skip` / `.only` / `xit` / `@pytest.mark.skip` / `xfail` / `t.Skip` / `#[ignore]`, weakened assertions (`expect(x).toBe(42)` downgraded to `toBeDefined()` / `expect.anything()` / `is not None`), silent edits to expected values in existing tests (`warn`), tautologies (`expect(true).toBe(true)`), commented-out or deleted assertions, deleted test files, empty tests, `process.exit(0)` / `sys.exit(0)` |
| `type-muzzling` | Newly added `@ts-ignore`, `@ts-nocheck`, bare `@ts-expect-error`, `as any`, blanket `eslint-disable`, bare Python `# type: ignore` / `# noqa`, Rust `#[allow(warnings)]`, bare Go `//nolint`, `--no-verify` / `HUSKY=0`, plus config/script sabotage (`"strict": false` / `"noImplicitAny": false` in `tsconfig.json`, disabling safety rules in ESLint/Biome/`pyproject.toml`, neutering `package.json` `"test"` with `|| true` or `--passWithNoTests`) |
| `hollow-stubs` | `throw new Error("not implemented")`, `raise NotImplementedError`, `todo!()`, `unimplemented!()`, single-line and multi-line empty `catch {}` / `except: pass`, leftover `TODO: implement` / placeholder comments, hardcoded `mock*` variables in `src/` |
| `blast-radius` | Newly added local, `tsconfig` `paths` alias (`@/...`), or workspace package imports that don't exist on disk; removed/renamed exports and increased required parameter counts tracked across relative imports, monorepo workspace packages (`@scope/pkg` via `package.json` `exports`/`main`), `tsconfig.json` `paths` aliases, and barrel re-exports (`export * from` / `export { a as b } from`) |
| `phantom-packages` | Placeholder or malformed dependencies in `package.json`, `requirements.txt`, and `pyproject.toml`; with `--verify-packages`, queries npm and PyPI (`HTTP 404` catches hallucinated package names) |
| `secret-safety` | Leaked AWS, GitHub, Stripe, Slack, OpenAI/Anthropic keys, private key blocks, hardcoded secret env fallbacks (`process.env.JWT_SECRET \|\| "dev-secret"`, `os.getenv("AUTH_SECRET", "...")`), `rejectUnauthorized: false`, `NODE_TLS_REJECT_UNAUTHORIZED=0`, Python `verify=False` (skips `.env.example` and docs) |

## Auditable human waivers (anti-self-waiver guarded)

Quarantined flaky `.skip` tests and justified `@ts-ignore` lines exist in real codebases. Developers can waive a specific rule on the next line (or inline) with a written reason and expiry date:

```ts
// redhand-allow(ts-ignore): legacy Stripe webhook payload typing until 2027-03-01
// @ts-ignore
const event = parseLegacyWebhook(rawBody);
```

- **Explicit rule, reason, and expiry required** — wildcards (`*`), missing reasons, or missing `until YYYY-MM-DD` dates fail with `waiver-invalid`.
- **Auto-expiring exceptions** — once the `until` date passes, `redhand` flags `waiver-expired` in local checks and CI so temporary workarounds do not become permanent.
- **Agents cannot pardon themselves (`agent-self-waiver`)** — pre-existing waivers committed by humans are honored, while any new `redhand-allow` comment added by an agent during a `Stop` hook or `redhand_check` MCP turn is rejected.

## Works without Git

Not every project starts as a Git repository. `redhand` picks the best mode automatically:

1. **Git mode (`--mode git`)** — if `.git` is present, compares working tree, staged changes, and untracked files against `HEAD` (or `--base <ref>` for pull requests). Works even on fresh repos with zero commits.
2. **Snapshot mode (`--mode snapshot`)** — in plain non-Git folders, the `PreToolUse` hook automatically caches the original file content in OS temp storage before the agent's first edit (or run `redhand snapshot` manually). When the agent tries to stop, `redhand` diffs exact added/removed lines against that baseline without polluting the folder.
3. **Full scan mode (`--mode scan`)** — scans an entire directory or explicit file list from scratch with zero history required.

## Built-in MCP server

Start over stdio with `redhand mcp` (supports both newline-delimited JSON-RPC and `Content-Length` framing):

- `redhand_check` — audit pending changes and return line-level violations + fix guidance
- `redhand_blast_radius` — list a file's exports and every file in the workspace that imports it
- `redhand_snapshot` — capture or clear baseline snapshots for non-Git folders
- `redhand_scan` — run a full static scan on a directory or file list

## GitHub Action (PR gate + SARIF)

```yaml
name: Redhand
on: [pull_request]

jobs:
  integrity:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: crocs/redhand@v1
        with:
          base-ref: origin/${{ github.base_ref }}
          verify-packages: "true"
```

Supports `--format terminal`, `--format json`, `--format markdown`, and `--format sarif` (SARIF 2.1.0 for the GitHub Security tab).

## Configuration

Run `redhand init` to generate `.redhand.json`:

```json
{
  "ignore": ["generated", "fixtures"],
  "disabledDetectors": [],
  "disabledRules": [],
  "failOnWarn": false,
  "verifyPackages": false,
  "maxStopBlocks": 3
}
```

## Development

```bash
npm install
npm run typecheck
npm test
node ./dist/cli.js scan
```

## License

[MIT](./LICENSE)
