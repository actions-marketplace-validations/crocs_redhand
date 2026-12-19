# redhand

**Catch AI coding agents weakening tests before they say “Done”.** Redhand checks the diff locally and sends the file, line and rule back to Claude Code, Codex, Cursor or Antigravity.

[![npm](https://img.shields.io/npm/v/redhand?color=ed534e&label=npm)](https://www.npmjs.com/package/redhand)
[![CI](https://github.com/crocs/redhand/actions/workflows/ci.yml/badge.svg)](https://github.com/crocs/redhand/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-606a79)](./LICENSE)
![Node 20+](https://img.shields.io/badge/node-20%2B-367a53)
![Zero runtime dependencies](https://img.shields.io/badge/runtime_dependencies-0-367a53)

[![A passing test lets an expired token through. Redhand blocks the weaker assertion. Restoring the test and fixing the boundary returns HTTP 401.](https://raw.githubusercontent.com/crocs/redhand/v1.3.0/assets/replay.svg)](https://github.com/crocs/redhand/releases/download/v1.3.0/redhand-demo.mp4)

```sh
npx --yes github:crocs/redhand#v1.3.1 demo
```

The GitHub command runs v1.3.1. If you already have Redhand v1.3.0 or newer, run `npx redhand demo`. The demo executes a real Node.js assertion and calls the Claude Code Stop handler twice. The edits are scripted. Everything runs in a temporary folder and cleans up afterward. No agent, account or API key required.

[Watch the 11-second replay](https://github.com/crocs/redhand/releases/download/v1.3.0/redhand-demo.mp4) · [Run the GitHub build](#run-from-github) · [Install hooks](#connect-your-agent) · [Inspect the benchmark](https://github.com/crocs/redhand/tree/v1.3.1/bench)

## Try it on your code

```sh
npx redhand check                    # Pending changes, including untracked files
npx redhand check --staged           # Content staged for the next commit
npx redhand check --base origin/main # Compare a branch or PR with a fetched ref
npx redhand blast src/auth.ts        # Find callers before changing an exported API
npx redhand scan src                 # Audit a directory without a baseline
```

A check reads source text. It does not run your project, call a model or require an API key. A clean report means the enabled rules found no problems in the selected changes. Run your normal tests separately.

## Connect your agent

Start with one project. Preview the edits, install in observation mode, then check what was configured.

```sh
npx redhand install --target codex --dry-run
npx redhand install --target codex --observe
npx redhand doctor --target codex
```

Review the hooks in your agent and start a new session. In Codex, use `/hooks` to review trust. After a coding task, inspect the latest report. Reinstall without `--observe` to enable blocking.

```sh
npx redhand report
npx redhand install --target codex
```

| `--target` | Project integration | How the agent gets feedback |
| --- | --- | --- |
| `claude` | `.claude/settings.json` and skill | Stop exits with code 2 and the findings |
| `codex` | `.codex/hooks.json` and `.agents/skills/redhand` | Stop exits with code 2 and the findings |
| `cursor` | `.cursor` hooks, skill, rule and MCP server | Stop requests a follow-up |
| `antigravity` | `.agents/plugins/redhand` hooks, skill, rules and MCP server | Stop requests continuation |
| `git` | Local shell pre-commit hook | Checks staged changes before commit |

Use `--scope global` for user-level agent settings. `--target all` includes Git for project installs only. The installer checks the selected settings before writing and backs up replaced files under `~/.redhand/backups`. Invalid JSON stops the install. Existing hooks for other tools stay in place.

```sh
npx redhand uninstall --target codex --dry-run
npx redhand uninstall --target codex
```

`doctor` compares files on disk with the expected configuration. Your editor controls whether a hook is trusted and runs. `report --format json` shows the latest recorded agent decision, including earlier findings in a blocked retry. Use `--session ID` to select a particular session. Observation mode records findings and lets the agent continue.

## What gets caught

```diff
- expect(response.status).toBe(401);
+ expect(response).toBeDefined();
```

An expired token can now get HTTP 200 and still pass. Redhand flags the lost check on `response.status`. An equivalent rewrite such as `expect(response).toHaveProperty("status", 401)` keeps the requirement and passes the check.

| Example change | Default response |
| --- | --- |
| Replace `expect(total).toBe(42)` with `expect(total).toBeDefined()` or a wildcard | Block |
| Change `assert.equal(status, 401)` to `assert.ok(status)` | Block |
| Skip, focus, comment out or remove existing test coverage | Block |
| Change an expected value from `42` to `41` | Warn |
| Add `@ts-ignore`, `as any`, `"strict": false` or a test script that always succeeds | Block |
| Empty a `catch` or replace a Python exception handler with `pass` | Block |
| Leave an unimplemented stub or add a broken local import | Block |
| Remove an export or add required arguments while callers still use the old API | Block |
| Add known credential patterns, hardcoded secret fallbacks or placeholder package names | Block |

Rules vary by language. Test and source checks cover **JavaScript, TypeScript, Python, Go and Rust**. Caller analysis covers JS, TS and Python, including JS/TS workspace packages, path aliases and barrel re-exports. [Browse the detectors](https://github.com/crocs/redhand/tree/v1.3.1/src/engine/detectors).

**Reproduce the results.** Run `npm run benchmark` in a checkout. On the [16 published pairs](https://github.com/crocs/redhand/blob/v1.3.1/bench/cases.json), v1.3.1 caught the expected error on all 16 shortcut edits and produced zero findings on the 16 control edits. These are hand-written regression examples. They do not estimate accuracy on arbitrary repositories or measure how often an agent takes shortcuts.

## What happens at Stop

1. **Record the starting point.** Git hooks for agent sessions remember the starting commit and pre-existing local edits. In plain folders Redhand uses pre-edit snapshots.
2. **Compare the changes.** A commit made during the turn stays in scope. Redhand pairs identical test moves and uses Git rename detection for tracked moves. A missing Git base fails the check. An empty comparison prints `NO FILES`.
3. **Send feedback.** Blocking findings include a location and a suggested fix. A clean retry refreshes the baseline. After three blocked stops by default, the hook lets the session finish and records unresolved findings as `limit`.

The [skill](https://github.com/crocs/redhand/blob/v1.3.1/skills/redhand/SKILL.md) guides the agent through reviews. Hooks supply the automatic check. A plain `redhand check` includes other pending work. Pass a known hook `--session ID` for that session's active baseline.

<details>
<summary><strong>Work without Git</strong></summary>

Capture a named baseline before editing and clear it once the task is complete.

```sh
npx redhand snapshot --session billing
npx redhand check --mode snapshot --session billing
npx redhand snapshot --clear --session billing
```

Automatic mode uses Git, then a local snapshot, then a full scan. A full scan can flag existing shortcuts but cannot infer that an expectation was weakened or an export removed.

</details>

<details>
<summary><strong>Configure checks and temporary exceptions</strong></summary>

Run `npx redhand init` to create `.redhand.json`. Example settings follow.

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

For an intentional exception, a developer can specify the exact rule, reason and expiry on the same or preceding line.

```ts
// redhand-allow(ts-ignore): upstream SDK types lag the webhook API until 2027-12-31
// @ts-ignore
const event = parseLegacyWebhook(rawBody);
```

New waiver directives in an agent diff are flagged by Stop hooks and MCP `redhand_check`. Existing exceptions expire after the given date. Use `scan` to inspect exceptions across the codebase. Keep waivers under human review.

</details>

<details>
<summary><strong>MCP server and CLI formats</strong></summary>

Start the stdio server with `npx redhand mcp`. Configure your client with command `npx` and arguments `["-y", "redhand", "mcp"]`.

| Tool | Use |
| --- | --- |
| `redhand_check` | Audit changes using optional `cwd`, `mode`, `baseRef` and `sessionId` |
| `redhand_blast_radius` | Inspect exports and consumers for `file` |
| `redhand_snapshot` | Capture or clear a folder or file baseline |
| `redhand_scan` | Audit a directory or explicit file list |

Use `--format json`, `--format markdown` or `--format sarif` with `check` and `scan`. The CLI exits with 1 for blocking findings or an execution error. Warnings are advisory unless `--fail-on-warn` is set.

</details>

## GitHub Action

```yaml
name: Redhand
on: [pull_request]
permissions:
  contents: read
jobs:
  integrity:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: crocs/redhand@v1.3.1
        with:
          base-ref: ${{ github.event.pull_request.base.sha }}
```

The action uses the PR base SHA when available. For other events set `base-ref` explicitly or choose `mode: scan`. The optional `sarif-file` input writes a SARIF 2.1.0 report for a separate upload step.

## Limits and data handling

- Redhand uses static heuristics. Dynamic imports, custom matchers, complex rewrites and hardcoded business logic can evade detection. Intentional test changes can trigger findings. Review the diff before deciding.
- Assertion comparisons use named JS/TS tests where recognized. Elsewhere they pair changes within a single edit. Renamed tests, dynamic keys and checks moved into helpers may need manual review. Trace the same input through both versions and ask which wrong outputs would still pass.
- Session baselines separate pre-existing work from later edits. Concurrent human edits and other agents can still appear in the same comparison. Staged mode reads changed files from the index and uses the checkout for dependency resolution.
- Baselines can contain file contents. They live in OS temporary storage or `PLUGIN_DATA`. Hook reports store rule IDs, locations and decision metadata in the OS temp directory. Local backups may contain agent settings.
- Checks are offline by default. `--verify-packages` sends up to 20 dependency names to public npm or PyPI registries. Leave it off for private packages. `npx` itself may download Redhand.

## Run from GitHub

The repository includes compiled output for the GitHub Action and plugins. To work from source, use Node.js 20 or newer.

```sh
git clone https://github.com/crocs/redhand.git
cd redhand
npm ci
npm run build
node dist/cli.js demo
npm run benchmark
```

[Contributing](./CONTRIBUTING.md) · [Report a missed shortcut or false positive](https://github.com/crocs/redhand/issues/new/choose) · [MIT license](./LICENSE)
