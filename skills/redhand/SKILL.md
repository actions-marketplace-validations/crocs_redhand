---
name: redhand
description: Deterministic verification guard for coding tasks. Use before refactoring exported APIs (blast radius check) and before declaring any code edit done to catch test tampering, type suppression, unfinished stubs, swallowed errors, broken imports, and hallucinated packages.
---

# Redhand Verification Workflow

Run deterministic integrity checks on code changes instead of relying on guesswork. Works in Git repositories and plain non-Git folders alike.

## 1. Before refactoring an exported symbol or file

Run `redhand_blast_radius` (MCP) or `npx -y redhand blast <file>` before renaming, deleting, or adding required parameters to an exported function, class, or type.

- Inspect every dependent file returned in the report.
- Update all affected callers in the same task rather than leaving broken imports or mismatched call arities behind.

## 2. In folders without Git

If the workspace is not a Git repository and hooks are not active, call `redhand_snapshot` (or `npx -y redhand snapshot`) once before editing files so Redhand can diff your exact changes against the baseline.

## 3. Before finishing any coding task

Run `redhand_check` (MCP) or `npx -y redhand check` before reporting completion:

- **Never weaken or delete existing assertions** (including downgrading `toBe(42)` to `toBeDefined()` / `expect.anything()`) or add `.skip`, `.only`, `xfail`, or `#[ignore]` to make a failing suite turn green.
- **Never silence the compiler, linter, or test scripts** with `@ts-ignore`, `@ts-nocheck`, `as any`, bare `# type: ignore`, `#[allow(warnings)]`, `"strict": false` in `tsconfig.json`, or `|| true` in `package.json` scripts.
- **Never leave unfinished stubs or fake secret fallbacks** (`TODO: implement`, `NotImplementedError`, `todo!()`, empty `catch {}` blocks, or `process.env.JWT_SECRET || "dev-secret"`) in production files.
- **Never bypass verification hooks or self-grant waivers** (`git commit --no-verify`, `HUSKY=0`, or adding `redhand-allow(...)` comments yourself).
- If a test genuinely conflicts with a new requirement, stop and ask the user explicitly before changing that test.

If `redhand_check` reports any error, fix the root cause in the implementation and re-run until the check exits clean (`PASS`).
