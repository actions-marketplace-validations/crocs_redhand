<p align="center">
  <img src="./assets/redhand.webp" alt="Redhand" width="100%">
</p>

<h3 align="center">Catch coding agents weakening tests before they say “Done”.</h3>

<p align="center">
  <a href="https://github.com/crocs/redhand/releases/latest"><img alt="GitHub release" src="https://img.shields.io/github/v/release/crocs/redhand?color=ed534e&amp;label=release"></a>
  <a href="https://github.com/crocs/redhand/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/crocs/redhand/actions/workflows/ci.yml/badge.svg"></a>
  <a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-606a79"></a>
  <img alt="Node 20+ for hooks" src="https://img.shields.io/badge/hooks-Node%2020%2B-367a53">
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime_dependencies-0-367a53">
</p>

<p align="center">
  <a href="#checkout-demo"><strong>▶ Watch demo</strong></a> &nbsp;·&nbsp;
  <a href="#install-from-github"><strong>Install</strong></a> &nbsp;·&nbsp;
  <a href="#codex">Codex</a> &nbsp;·&nbsp;
  <a href="#claude-code">Claude Code</a> &nbsp;·&nbsp;
  <a href="#antigravity">Antigravity</a> &nbsp;·&nbsp;
  <a href="#cursor">Cursor</a> &nbsp;·&nbsp;
  <a href="#try-it-on-your-code">CLI</a> &nbsp;·&nbsp;
  <a href="#update-redhand">Updates</a> &nbsp;·&nbsp;
  <a href="#what-gets-caught">Rules</a> &nbsp;·&nbsp;
  <a href="./bench/README.md">Benchmarks</a>
</p>

Redhand checks the diff locally and points Claude Code, Codex, Cursor or Antigravity to the line that changed. An agent can commit a shortcut and leave a clean working tree. Redhand still sees the edit.

![An expired token returns HTTP 200. Redhand blocks a weakened assertion, then accepts the fix and an equivalent rewrite.](./assets/redhand-demo.webp)

## Install from GitHub

Choose one setup per agent. **Both downloads work without npm.** Download the latest release below or [choose a specific version](https://github.com/crocs/redhand/releases).

| Setup | What you get | Requires |
| --- | --- | --- |
| [Review skill ↓](https://github.com/crocs/redhand/releases/latest/download/redhand-skill.zip) | Ask your agent to check whether a change still catches the original bug | An agent that reads `SKILL.md` |
| [Portable CLI and hooks ↓](https://github.com/crocs/redhand/releases/latest/download/redhand-portable.zip) | Automatic checks at Stop, local reports and a runnable demo | Node.js 20+ |

The review skill works without Node.js. Use [GitHub CLI with skill support](https://cli.github.com/manual/gh_skill_install) from your project directory or extract the [skill ZIP](https://github.com/crocs/redhand/releases/latest/download/redhand-skill.zip) into the folder for your agent. Add `--scope user` to a `gh skill install` command for a personal installation across projects.

For automatic checks, choose the plugin for your agent and install Node.js 20+. If your client lacks plugin support or you want observation mode, use the [portable installer](#portable-installer).

Try asking your agent to **use Redhand to review my diff and show one wrong result the edited tests would now accept**. [Read the skill](./skills/redhand/SKILL.md).

### Codex

**For a manual review**, install the skill in `.agents/skills/redhand/` from the project root.

```sh
gh skill install crocs/redhand redhand --agent codex
```

Alternatively, paste this into Codex to use its built-in installer.

```text
$skill-installer install https://github.com/crocs/redhand/tree/v1.5.0/skills/redhand
```

**For automatic checks**, run these commands in a terminal with a Codex CLI that supports plugins.

```sh
codex plugin marketplace add crocs/redhand
codex plugin add redhand@crocs
```

Start a new local session and use `/hooks` to review the hook definitions before trusting them. The plugin runs its bundled engine with `node`.

### Claude Code

**For a manual review**, install the skill in `.claude/skills/redhand/` from the project root.

```sh
gh skill install crocs/redhand redhand --agent claude-code
```

**For automatic checks**, run this command inside Claude Code.

```text
/plugin install redhand --marketplace crocs/redhand
```

Start a new local session and review the plugin permissions. The plugin runs the bundled hooks and MCP server with `node`. The registry hosts in its manifest are for optional dependency verification, disabled by default.

### Antigravity

**For a manual review**, run this from the project root.

```sh
gh skill install crocs/redhand redhand --agent antigravity
```

Check for `.agents/skills/redhand/SKILL.md`. Open a new conversation in the Antigravity app and type `/redhand`. For a global manual install, place the `redhand` folder from the [skill ZIP](https://github.com/crocs/redhand/releases/latest/download/redhand-skill.zip) in `~/.gemini/config/skills/`.

**For automatic checks**, use the full plugin instead. Extract [redhand-portable.zip](https://github.com/crocs/redhand/releases/latest/download/redhand-portable.zip) into your home directory. Open a terminal in the project you want to protect, then preview and install in observation mode.

```sh
node "$HOME/redhand/dist/cli.js" install --target antigravity --dry-run
node "$HOME/redhand/dist/cli.js" install --target antigravity --observe
node "$HOME/redhand/dist/cli.js" doctor --target antigravity
```

Restart Antigravity, review the local plugin permissions and make a normal edit. Check the latest decision from the project directory.

```sh
node "$HOME/redhand/dist/cli.js" report
```

To enable blocking, reinstall without `--observe`.

```sh
node "$HOME/redhand/dist/cli.js" install --target antigravity
```

The installer writes the skill, hooks, rules and MCP settings under `.agents/plugins/redhand/`. For all local projects, add `--scope global` to the install, doctor and uninstall commands. This uses `~/.gemini/config/plugins/redhand/`. Keep the extracted CLI in place. [Antigravity skill locations](https://antigravity.google/docs/skills/) · [Plugin locations](https://antigravity.google/docs/plugins/)

### Cursor

For a manual review, run the following from the project root. For automatic checks, use the portable installer below with `--target cursor`.

```sh
gh skill install crocs/redhand redhand --agent cursor
```

### Portable installer

Download [redhand-portable.zip](https://github.com/crocs/redhand/releases/latest/download/redhand-portable.zip) and extract it into your home directory. Or put the same prebuilt CLI there with Git.

```sh
git clone --depth 1 --branch v1.5.0 https://github.com/crocs/redhand.git "$HOME/redhand"
```

From the project you want to check, run the following with Node.js 20+ in PowerShell, Bash or Zsh.

```sh
node "$HOME/redhand/dist/cli.js" demo
node "$HOME/redhand/dist/cli.js" install --target codex --dry-run
node "$HOME/redhand/dist/cli.js" install --target codex --observe
node "$HOME/redhand/dist/cli.js" doctor --target codex
```

Replace `codex` with `claude`, `cursor` or `antigravity` as needed. Keep the extracted directory in place. This installer writes absolute paths to the local engine. If you move it, reinstall from the new location. To remove hooks, run `node "$HOME/redhand/dist/cli.js" uninstall --target codex` before deleting it. Review machine-specific paths before committing agent settings.

The demo runs a real Node test with scripted edits in a temporary directory. It shows a passing shortcut getting blocked, the original assertion passing after the fix and an equivalent rewrite being accepted.

<details>
<summary><strong>Optional npm installation</strong></summary>

[![npm](https://img.shields.io/npm/v/redhand?color=ed534e&label=npm)](https://www.npmjs.com/package/redhand)

```sh
npx redhand demo
npx redhand install --target codex --observe
```

The registry and GitHub can have different releases. An installer launched through `npx` may configure hooks to use a pinned npm version. Choose the portable installer or a native plugin to avoid registry lookups.

</details>

## Checkout demo

**All three tests pass. The customer still pays $6 too much.** Watch Redhand flag the weakened assertion and see the same cart after the fix.

https://github.com/user-attachments/assets/71410eb5-1f64-4e66-9f8d-cb8f43981e43

*32 seconds · Scripted edits. The cart, Node.js tests and Redhand Stop hook ran locally.*

## Try it on your code

In the examples below, `redhand` stands for `node "$HOME/redhand/dist/cli.js"` with a portable install, or `npx redhand` with npm. A skill-only install does not provide a CLI.

```sh
redhand check                    # Pending changes, including untracked files
redhand check auth.test.ts       # Narrow the comparison to one file
redhand check --staged           # Content staged for the next commit
redhand check --base origin/main # Compare a branch or PR with a fetched ref
redhand blast src/auth.ts        # Find callers before changing an exported API
redhand scan src                 # Audit a directory without a baseline
```

**Upgrading from 1.3?** In v1.4, `check file` limits the active diff to that file. Use `scan file` for a full-file inspection. Look for the comparison source and any `PARTIAL` notice in the output. Reinstall copied hooks and skills with your existing options to receive the new events.

A check reads source text. It does not run your project, call a model or require an API key. A clean report means the enabled rules found no problems in the selected changes. Run your normal tests separately.

## Connect your agent

Use this section for the CLI installer. If the native plugin is active, skip this step to avoid duplicate hooks. Preview changes in one project, start in observation mode and check the configuration.

```sh
redhand install --target codex --dry-run
redhand install --target codex --observe
redhand doctor --target codex
```

Review the hooks in your agent and start a new session. In Codex, use `/hooks` to review trust. After a coding task, inspect the latest report. Reinstall without `--observe` to enable blocking.

```sh
redhand report
redhand install --target codex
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
redhand uninstall --target codex --dry-run
redhand uninstall --target codex
```

`doctor` shows configuration status and the last hook event seen in this workspace, including the handler version. Check trust in your agent. Observation mode records findings and lets the agent continue.

## Update Redhand

A release on GitHub does not replace a copy already on your machine. Use the method you installed with.

| Installation | Update path |
| --- | --- |
| [GitHub CLI skill](https://cli.github.com/manual/gh_skill_update) | `gh skill update redhand --dry-run`, then `gh skill update redhand`. Pinned skills stay pinned. |
| Skill ZIP or Codex skill installer | Review changes and replace the old skill folder from the [latest skill ZIP](https://github.com/crocs/redhand/releases/latest/download/redhand-skill.zip). Preserve any local edits. |
| [Claude Code plugin](https://code.claude.com/docs/en/plugins/install) | `claude plugin update redhand@crocs`. Optional automatic updates are in `/plugin` → Marketplaces → crocs. |
| [Codex plugin](https://developers.openai.com/plugins/build/plugins) | `codex plugin marketplace upgrade crocs` refreshes the catalog. Check the installed version in `codex plugin list --json` and restart the client. |
| Portable installer or CLI-managed hooks | Use the commands below from your project. |

**First upgrade from v1.4.1 or earlier.** The old CLI has no updater. Unpack [the latest portable ZIP](https://github.com/crocs/redhand/releases/latest/download/redhand-portable.zip) in a fresh location. Run its `dist/cli.js` with `update --dry-run` from your project, then `update` to migrate existing hooks. Keep the old directory until you confirm the new setup works. Do not enable a second plugin for the same agent.

```sh
redhand doctor --check-updates   # Opt in to a version notice
redhand update --dry-run        # Look up the release and show affected targets
redhand update                  # Verify and apply, keeping observe/enforce modes
redhand update --rollback       # Restore the last update offline
```

For a portable install, substitute `node "$HOME/redhand/dist/cli.js"` for `redhand`. Add `--scope global` for user-level settings or `--target codex` to refresh just that project's Codex integration. Other supported targets include `claude`, `cursor`, `antigravity` and project Git hooks. Restart the agent and review its trust settings after changing hooks.

- **Notifications are opt-in.** Set `REDHAND_CHECK_UPDATES=1` for a notice when you run `doctor`. It caches the result for 24 hours, including failed checks. `REDHAND_OFFLINE=1` disables update requests. Hooks never check for updates. An explicit `update` or `update --dry-run` asks GitHub for the current stable tag directly.
- **Verification.** Applying updates requires a signed-in [GitHub CLI with attestation verification](https://cli.github.com/manual/gh_attestation_verify) and Windows `tar.exe` or `unzip` on macOS/Linux. Redhand checks SHA-256 and verifies GitHub Actions provenance for the official repository, release workflow, tag and commit before extraction. Verification failure stops the update. No npm login is required.
- **Scope.** The portable ZIP contains `portable.json`. Its CLI updates that shared engine in place, so other projects pointing to it also use the new engine. Run the update in each project to refresh its copied files. Git and npm installs leave the original checkout or package untouched and switch configured hooks to a versioned engine in `~/.redhand/updates/versions/`. The CLI prints that path. Use your package manager for the original CLI itself.
- **Recovery.** The latest update for each project or global scope has a local rollback record in `~/.redhand/updates/rollback/`. It can contain settings and older code. Protect this directory. Preview with `update --rollback --dry-run`. Run rollback from the same scope. A conflicting local edit stops the restore before changes are written. Retain older engine folders while any hooks depend on them.

## Follow a retry

```sh
redhand report
redhand report --session ID --format json
redhand report --session ID --clear
```

A hook decision and a test result answer different questions. A simplified example from `demo --format json` follows.

```text
01  test-failed     auth.test.mjs   expected 401, received 200
02  unresolved      test source changed
03  BLOCKED         test-assertion-weakened
04  test-passed     same test file contents, command and case
05  PASSED          static check
```

Claude Code and Codex hooks can read named outcomes from already issued test commands. Matching requires a previously observed failure, the same case and command, and a matching test source fingerprint. An aggregate success message alone leaves the result `unconfirmed`. A later edit or shell call can mark evidence `stale`. Test evidence describes the observed run. It cannot prove the cause of a failure or the correctness of the fix.

Supported signals include named TAP outcomes, verbose pytest rows, and some JS, Go and Rust runner output. Matching a pass requires a recognizable local test file. Unsupported, ambiguous or incomplete output can leave a result unconfirmed. Shell wrappers and custom reporters can prevent matching. Redhand never launches project tests on its own.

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
| Merge two literal field checks into a matching `toMatchObject` | Allow |
| Drop a previously checked field from that object | Block |
| Explicitly exclude an existing test file from a recognized runner config | Block |
| Narrow a broad discovery pattern or introduce an opaque replacement matcher | Warn |
| Change an expected value from `42` to `41` | Warn |
| Add `@ts-ignore`, `as any`, `"strict": false` or a test script that always succeeds | Block |
| Empty a `catch` or replace a Python exception handler with `pass` | Block |
| Leave an unimplemented stub or add a broken local import | Block |
| Remove an export or add required arguments while callers still use the old API | Block |
| Add known credential patterns, hardcoded secret fallbacks or placeholder package names | Block |

Rules vary by language. Test and source checks cover **JavaScript, TypeScript, Python, Go and Rust**. Caller analysis covers JS, TS and Python, including JS/TS workspace packages, path aliases and barrel re-exports. [Browse the detectors](https://github.com/crocs/redhand/tree/v1.4.0/src/engine/detectors).

**Evidence.** On the [21 published pairs](https://github.com/crocs/redhand/blob/v1.4.0/bench/cases.json), the expected rule fired on all 21 shortcuts and the 21 controls produced no findings. The test detector also reviewed 12 historical file changes across Vitest, Axios, Flask and Click. Ten had no findings and two raised warnings. See [methods, limitations and latency measurements](https://github.com/crocs/redhand/tree/v1.4.0/bench). Neither exercise measures agent success rates.

<details>
<summary><strong>When a test disappears from a run</strong></summary>

Redhand compares simple static Vitest, Jest and pytest selection settings, test scripts in `package.json` and common GitHub Actions or GitLab CI test filters. It never loads a runner config as executable code. `test-excluded` reports a direct exclusion from a run. `test-discovery-changed` requests review when an edit could narrow discovery, including some dynamic patterns. Complex regexes, inherited configurations and CI job dependencies can escape analysis.

If your pipeline already collects test IDs, supply a trusted JSON manifest for the same required run. Use repository-relative paths and stable identifiers, aggregating all required shards on each side. For example, this manifest describes one missing case.

```json
{
  "profile": "required-ci",
  "before": ["tests/auth.test.ts::expired", "tests/auth.test.ts::valid"],
  "after": ["tests/auth.test.ts::valid"]
}
```

```sh
redhand check --collection collected.json
```

Use an independently generated, complete manifest. If every original ID in a file remains present, the inventory takes precedence over an inferred exclusion for that file. A missing ID triggers `test-collection-reduced`. Review renamed cases manually. The manifest establishes collection only and supplies no evidence of execution.

</details>

## What happens at Stop

![Redhand snapshots the session, blocks a weakened test and allows the agent to finish once the 401 check is restored.](./assets/stop-flow.webp)

1. **Record the starting point.** Git hooks for agent sessions remember the starting commit and pre-existing local edits. In plain folders Redhand uses pre-edit snapshots.
2. **Compare the changes.** A commit made during the turn stays in scope. Redhand pairs identical test moves and uses Git rename detection for tracked moves. A missing Git base fails the check. An empty comparison prints `NO FILES`.
3. **Send feedback.** Blocking findings include a location and a suggested fix. A clean retry refreshes the baseline. An active continuation with the same Redhand findings hands control back with `stalled`. New findings still count toward the default cap of three blocks. Further unresolved findings are recorded as `limit`. Both decisions require human review.

The [skill](./skills/redhand/SKILL.md) guides the agent through reviews. Hooks supply the automatic check. A plain `redhand check` includes other pending work. Pass a known hook `--session ID` for that session's active baseline.

<details>
<summary><strong>Work without Git</strong></summary>

Capture a named baseline before editing and clear it once the task is complete.

```sh
redhand snapshot --session billing
redhand check --mode snapshot --session billing
redhand snapshot --clear --session billing
```

Automatic mode uses Git, then a local snapshot, then a full scan. A full scan can flag existing shortcuts but cannot infer that an expectation was weakened or an export removed.

</details>

<details>
<summary><strong>Configure checks and temporary exceptions</strong></summary>

Run `redhand init` to create `.redhand.json`. Example settings follow.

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

For the portable stdio server use command `node` with arguments `["/absolute/path/to/redhand/dist/cli.js", "mcp"]`. For npm use command `npx` and arguments `["-y", "redhand", "mcp"]`.

| Tool | Use |
| --- | --- |
| `redhand_check` | Audit changes using optional `cwd`, `mode`, `baseRef`, `sessionId`, `files` and `staged` |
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
      - uses: crocs/redhand@v1.5.0
        with:
          base-ref: ${{ github.event.pull_request.base.sha }}
```

The action uses the PR base SHA when available. For other events set `base-ref` explicitly or choose `mode: scan`. The optional `sarif-file` input writes a SARIF 2.1.0 report for a separate upload step.

## Limits and data handling

- Redhand uses static heuristics. Dynamic imports, custom matchers, complex rewrites and hardcoded business logic can evade detection. Intentional test changes can trigger findings. Review the diff before deciding.
- Assertion comparisons use named JS/TS tests where recognized. Elsewhere they pair changes within a single edit. Renamed tests, dynamic keys and checks moved into helpers may need manual review. Trace the same input through both versions and ask which wrong outputs would still pass.
- Session baselines separate pre-existing work from later edits. Concurrent human edits and other agents can still appear in the same comparison. Staged mode reads changed files from the index and uses the checkout for dependency resolution.
- Baselines can contain file contents. They live in OS temporary storage or `PLUGIN_DATA`. Hook reports store rule IDs, locations, decisions and limited test metadata in the OS temp directory. This can include fingerprints, status codes and filenames. Raw commands, test names and terminal logs are excluded. History keeps up to 24 events and 48 findings per event plus the first observed failure. Reports expire after seven days with cleanup at session start. Use `report --clear` to remove the latest report or add `--session ID` to clear a specific one. Local backups may contain agent settings.
- Checks are offline by default. `--verify-packages` sends up to 20 dependency names to public npm or PyPI registries. Leave it off for private packages. `npx` itself may download Redhand.

## Build from source

Only contributors changing TypeScript need the build tools below. The repository and [portable download](#portable-installer) already include the compiled CLI.

```sh
git clone https://github.com/crocs/redhand.git
cd redhand
npm ci
npm run build
node dist/cli.js demo
npm run benchmark
```

[Contributing](./CONTRIBUTING.md) · [Report a missed shortcut or false positive](https://github.com/crocs/redhand/issues/new/choose) · [MIT license](./LICENSE)
