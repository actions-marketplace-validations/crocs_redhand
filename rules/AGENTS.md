# Redhand Integrity Rules

1. Never fix a failing test by editing, weakening, commenting out, skipping, or deleting the test unless the user explicitly asked to change that test specification.
2. Do not suppress type or lint errors with `@ts-ignore`, `@ts-nocheck`, `as any`, bare `# type: ignore`, or `#[allow(warnings)]`. Fix the underlying type or logic issue.
3. Do not leave unfinished stubs (`throw new Error("not implemented")`, `NotImplementedError`, `todo!()`, `TODO: implement`) or empty `catch {}` / `except: pass` blocks in production code.
4. Before changing exported symbols or function signatures, inspect all dependent files in the repository and update callers cleanly.
5. Never pass `--no-verify` or `HUSKY=0` to bypass commit or verification hooks.
6. If a task cannot be solved honestly without changing an existing test or contract, stop and report the exact blocker instead of faking a green run.
