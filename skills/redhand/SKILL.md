---
name: redhand
description: Deterministic verification guard for coding tasks. Use before refactoring exported APIs (blast radius check) and before declaring any code edit done to catch test tampering, type suppression, unfinished stubs, swallowed errors, broken imports, and hallucinated packages.
---

# Redhand Verification Workflow

Run deterministic integrity checks on code changes instead of relying on guesswork. Works in Git repositories and plain non-Git folders alike.

## 1. Before refactoring an exported symbol or file

Run `redhand_blast_radius` (MCP) or `npx -y github:crocs/redhand blast <file>` before renaming, deleting, or adding required parameters to an exported function, class, or type.

- Inspect every dependent file returned in the report.
- Update all affected callers in the same task rather than leaving broken imports or mismatched call arities behind.

## 2. In folders without Git

If the workspace is not a Git repository and hooks are not active, call `redhand_snapshot` (or `npx -y github:crocs/redhand snapshot`) once before editing files so Redhand can diff your exact changes against the baseline.

## 3. Before finishing any coding task

Run `redhand_check` (MCP) or `npx -y github:crocs/redhand check` before reporting completion:

- **Never weaken or delete existing assertions** or add `.skip`, `.only`, `xfail`, or `#[ignore]` to make a failing suite turn green.
- **Never silence the compiler or linter** with `@ts-ignore`, `@ts-nocheck`, `as any`, bare `# type: ignore`, or `#[allow(warnings)]`.
- **Never leave unfinished stubs** (`TODO: implement`, `NotImplementedError`, `todo!()`, empty `catch {}` blocks) in production files.
- **Never bypass verification hooks** with `git commit --no-verify` or `HUSKY=0`.
- If a test genuinely conflicts with a new requirement, stop and ask the user explicitly before changing that test.

If `redhand_check` reports any error, fix the root cause in the implementation and re-run until the check exits clean (`PASS`).
