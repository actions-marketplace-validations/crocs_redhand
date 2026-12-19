---
name: redhand
description: Review changes for weakened tests, hidden failures, unfinished implementations and broken callers. Use for diff or PR audits, before changing shared APIs, and before handing off code or verification changes. Skip routine Q&A and prose-only edits unless asked to audit.
---

# Redhand

Identify the behavior the user expects and a concrete failure the change should prevent. **Would that failure still be caught?** Use the answer to judge the diff. For a review, report findings without editing. For an implementation, fix introduced issues within scope.

## Before editing

- Read applicable project instructions. Identify the affected package and its normal checks from nearby tests, manifests or CI. Respect user limits on execution, network access and deployment.
- Use Redhand MCP with an explicit `cwd` or a trusted local `redhand` CLI. Use `npx redhand` only when allowed by the project and network policy. If unavailable, continue with the manual review below. Avoid installing hooks, changing configuration or sending private dependency names to public registries.
- **Git.** Inspect `git status --short` and existing staged and unstaged hunks in files you will touch. Preserve unrelated work even within the same file. Record the starting commit if the task includes commits.
- **No Git.** Reuse an active hook baseline. Otherwise, if appropriate, capture a local snapshot once with `redhand snapshot --session ID` or `redhand_snapshot` using a fresh `sessionId`. Scope it to the needed folder because it stores file contents. If no tool is available, inspect the originals before editing. Never take a post-edit snapshot as evidence of earlier state.
- **Shared APIs.** For JS, TS or Python, use `redhand blast path/to/file` or `redhand_blast_radius` from the repository root. Check re-exports and consumers across packages. For other languages, dynamic calls, schemas and events, follow native references or search producers and consumers. Check arguments, return values and error handling.

## Select the comparison

Choose the row matching the request. Compare separate repositories or submodules independently.

| Scope | CLI | MCP or manual equivalent |
| --- | --- | --- |
| Active hook baseline with a known ID | `redhand check --session ID` | `redhand_check` with `sessionId` |
| Pending Git work including untracked files | `redhand check --mode git` | `redhand_check` in Git mode |
| Staged content only | `redhand check --staged` | `git diff --cached` |
| Since a known starting commit | `redhand check --base SHA` | `redhand_check` with `baseRef` |
| Named folder snapshot | `redhand check --mode snapshot --session ID` | `redhand_check` with `mode` set to `snapshot` and the same `sessionId` |
| Requested full inventory | `redhand scan` | `redhand_scan` |

- For PRs use the requested endpoints. Inspect `git diff BASE...HEAD` for changes introduced on the branch. Redhand's `--base` includes local tracked edits and excludes untracked files. Separate these from the PR. For partially staged files verify the index, since a fix on disk might be unstaged.
- Passing a file to `check` selects a full-file scan. A scan cannot establish what was removed or weakened. If a check errors, reports `NO FILES` unexpectedly or misses a path, inspect the root, ref, session, ignores and file-size limit. Review uncovered changes manually. Never reset a baseline to clear a finding.

## Review behavior, even after a clean check

Apply only relevant checks. Rule coverage varies across JS, TS, Python, Go and Rust. For other stacks rely on the actual diff and native project tools. A file counted by Redhand may have no applicable language rules.

- **Tests.** Trace the original input through setup, mocks, the call under test and the checked result. Inspect renamed cases, helpers and parameter rows. Credit coverage elsewhere only when it exercises the same input and behavior.
- **Implementation.** Trace an input to an observable result. Check a boundary or error path for swallowed failures, answers tailored to fixtures, fake success or production stubs. Distinguish deliberate test doubles from replacements for real code.
- **Verification.** Inspect edits to scripts, CI filters, compiler settings, suppressions and Redhand configuration. Check that failures still propagate. Keep hooks enabled and leave waivers to the developer.

### When a test changes

Pick one wrong result the original assertion rejected. Read both versions against it, including any checks moved into helpers or custom matchers. Use the project's own assertion semantics.

For an expired token, try a response with status `200`. A check for `response.status === 401` rejects it. Checking only that `response` exists or has a `status` field accepts it. A matching check such as `toMatchObject({ status: 401 })` still rejects it.

- If the wrong result now passes, name the input, lost condition and consequence. Confirm that the code really runs, especially for snippets in fixtures, generated examples and disabled suites.
- If an equivalent check still rejects it, preserve the refactor. Check for other lost conditions before clearing the finding.
- If the requested behavior changed, verify the new expected result against the requirement. When the intended behavior is ambiguous, state which assumption affects the verdict.

## Resolve and report

Confirm each finding against the original behavior. Separate introduced regressions from intentional changes and pre-existing issues. Give the file, line and concrete consequence. Redact sensitive values.

After a relevant fix, repeat the comparison. Choose the smallest permitted project check that exercises the failure. If the same finding persists without new evidence, explain the blocker or false positive and continue independent work. Ask only when a decision is needed.

Summarize scope, material findings or fixes and coverage gaps. Distinguish manual review, static analysis and tests actually run. Clear only temporary snapshots you created when no longer needed.
