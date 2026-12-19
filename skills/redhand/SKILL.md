---
name: redhand
description: Review a code diff for weakened tests, suppressed checks, stubs and broken callers with Redhand. Use before changing exported APIs, when auditing an agent’s edits, or before handing off code changes. Skip read-only Q&A and prose-only edits unless an audit is requested.
---

# Redhand

Keep the user's acceptance criteria intact. Use the available Redhand MCP tools or the project's local `redhand` executable. If the project uses npx, the equivalent commands below run from the workspace root. Follow the project's package and network policy.

## Choose the comparison before editing

- **Git** — Check `git status --short` and inspect existing diffs in files you will touch. Keep track of the starting commit if this task includes commits. Preserve unrelated work, including uncommitted edits in the same file.
- **Without Git** — If no hook is recording the edits, capture a baseline once with `redhand_snapshot` or `npx redhand snapshot --session TASK_ID`. Reuse that same `sessionId` when checking. Never refresh the baseline to clear a finding.
- **Exported API changes** — Run `redhand_blast_radius` or `npx redhand blast path/to/file.ts` first. Check the listed consumers, aliases and re-exports. Also inspect dynamic usages the static graph may miss.

## Review the actual change

Use `redhand_check` or `npx redhand check` for pending changes. Select a narrower comparison when available.

| Scope | How to check |
| --- | --- |
| Existing hook session with a known ID | `redhand_check` with `sessionId`, or `npx redhand check --session ID` |
| Work already committed | `npx redhand check --base START_COMMIT` or MCP `baseRef` |
| Staged content | `npx redhand check --staged` |
| Named folder snapshot | `npx redhand check --mode snapshot --session TASK_ID` |
| Explicit full audit | `redhand_scan` or `npx redhand scan` |

A default Git check includes other pending edits. A full scan treats eligible lines as new and cannot compare previous expectations. If no baseline exists, state that limitation. A zero-file result after edits warrants checking the directory, base, ignored paths and session ID.

## Act on evidence

1. Match each finding to a real change in scope. For a weakened assertion, recover the original expectation and fix the behavior. When the user explicitly changed the contract, update the affected test to assert the new behavior with equal precision.
2. Address introduced root causes. Keep type checks, verification scripts and hooks enabled. Leave waivers to the developer. Never edit unrelated work to clear the report.
3. Recheck after a relevant fix. If the same finding remains and there is no new evidence, stop retrying. For a false positive, pre-existing issue or ambiguous contract, explain the rule, location and evidence. Ask only if a decision is needed.
4. Summarize what was checked, pending findings and any skipped validation. Distinguish Redhand's static findings from actual build and test results. Respect user limits on running tests.
